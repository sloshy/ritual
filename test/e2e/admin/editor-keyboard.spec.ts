import { test, expect } from '../helpers/test'
import type { DeckFullLoadResult } from '../../../src/admin/api/load-results'
import { type Page } from '@playwright/test'
import type { ScryfallCard } from '../../../src/scryfall/types'
import type { SearchDebounceOverride } from '../../../src/config/search-debounce'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openListEditor } from '../helpers/editor-nav'
import { fulfillJson } from '../helpers/fulfill'
import { holdRoute } from '../helpers/hold'
import { mockCardLookups, mockConfigApi } from '../helpers/mock-admin'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import { disableSearchDebounce } from '../helpers/search-modal'

// The deck's single existing card, its cheapest printing and the first of its
// printings (so the price lookup an add starts names it cheapest too). Its
// printings list is long enough to fill several grid rows so row-wise
// navigation has somewhere to go.
const BOLT = makeMockScryfallCard({
  id: 'bolt-lea-161',
  name: 'Lightning Bolt',
  type_line: 'Instant',
  set: 'lea',
  set_name: 'Limited Edition Alpha',
  collector_number: '161',
  prices: { usd: '1.00' },
})

const BOLT_PRINTINGS: ScryfallCard[] = [
  BOLT,
  ...Array.from({ length: 7 }, (_, i) =>
    makeMockScryfallCard({
      id: `bolt-printing-${i + 1}`,
      name: 'Lightning Bolt',
      type_line: 'Instant',
      set: 'lea',
      set_name: 'Limited Edition Alpha',
      collector_number: String(162 + i),
      prices: { usd: '1.00' },
    }),
  ),
]

// A second card whose printing has both finishes, so adding it always stops on
// the finish/condition step instead of being auto-resolved.
const HELIX = makeMockScryfallCard({
  id: 'helix-rav-154',
  name: 'Lightning Helix',
  type_line: 'Instant',
  finishes: ['nonfoil', 'foil'],
  set: 'rav',
  set_name: 'Ravnica: City of Guilds',
  collector_number: '154',
  prices: { usd: '2.00', usd_foil: '8.00' },
})

/** The change events posted by the last save, captured by {@link openDeckEditor}'s mock. */
type SavedDeckChange = { action: string; cardName?: string; cardId?: number }

async function openDeckEditor(
  page: Page,
  onSave?: (changes: SavedDeckChange[]) => void,
): Promise<void> {
  await disableSearchDebounce(page)
  await gotoAdminDashboard(page)

  await fulfillJson(
    page,
    '**/api/decks',
    { decks: [{ slug: 'keyboard-deck', name: 'Keyboard Deck' }] },
    { method: 'GET' },
  )

  await fulfillJson(page, '**/api/deck/keyboard-deck', {
    success: true,
    view: 'full',
    slug: 'keyboard-deck',
    totalCount: 1,
    warnings: [],
    deck: {
      name: 'Keyboard Deck',
      sections: [
        {
          name: 'Main',
          cards: [
            {
              quantity: 1,
              name: 'Lightning Bolt',
              set: 'lea',
              collectorNumber: '161',
              effectiveLabels: [],
            },
          ],
        },
      ],
    },
    cards: { 'Lightning Bolt': BOLT },
    printings: { 'Lightning Bolt': BOLT_PRINTINGS },
    // The cheapest in every currency, as the price lookup an add starts names it.
    lowestPriceCards: { 'Lightning Bolt': BOLT },
    lowestPriceCardsEur: { 'Lightning Bolt': BOLT },
    lowestPriceCardsTix: { 'Lightning Bolt': BOLT },
    symbolMap: {},
    frontMatter: {},
    contentHash: 'keyboard-deck-hash',
  } satisfies DeckFullLoadResult)

  await fulfillJson(page, '**/api/deck/keyboard-deck/save', (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      changes?: SavedDeckChange[]
    }
    onSave?.(body.changes ?? [])
    return { success: true, message: 'Saved', contentHash: 'hash-2' }
  })

  await fulfillJson(page, '**/api/autocomplete*', {
    success: true,
    names: ['Lightning Bolt', 'Lightning Helix'],
  })

  const lookups: Record<string, readonly ScryfallCard[]> = {
    'Lightning Bolt': BOLT_PRINTINGS,
    'Lightning Helix': [HELIX],
  }
  await mockCardLookups(page, (name) => lookups[name] ?? [])

  await openListEditor(page, 'deck')
  const select = page.locator('#deck-select')
  await page.waitForFunction(() => (document.querySelector('select')?.options.length ?? 0) > 1, {
    timeout: 10_000,
  })
  await select.selectOption('keyboard-deck')
  await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
}

/** Advance the open search modal to the printing step for `cardName`. */
async function gotoPrintingStep(page: Page, cardName: string): Promise<void> {
  const searchInput = page.locator('.search-modal input[type="text"]')
  await expect(searchInput).toBeVisible({ timeout: 5_000 })
  await searchInput.fill(cardName)
  await page.locator('.search-result-item', { hasText: cardName }).click()
  await expect(page.locator('.modal-heading-flex')).toContainText('Select a printing', {
    timeout: 5_000,
  })
}

/** Drive `cardName` from the search step through to the finish/condition step. */
async function gotoFinishCondition(page: Page, cardName: string): Promise<void> {
  await gotoPrintingStep(page, cardName)
  // The heading appears before the printings load; a key pressed into an empty
  // grid is lost, so wait for a tile and for the arrow to highlight it.
  await expect(page.locator('.printing-select-card').first()).toBeVisible({ timeout: 5_000 })
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('.printing-select-card--highlighted')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(page.locator('.modal-heading-flex')).toContainText('Set finish & condition', {
    timeout: 5_000,
  })
}

/** The printing grid's live column count, as row navigation computes it. */
async function gridColumns(page: Page): Promise<number> {
  return page.evaluate(() => {
    const grid = document.querySelector('.printing-select-grid')
    // Absent means the caller measured too early; 1 would read as a layout bug.
    if (!grid) throw new Error('printing grid not mounted')
    return getComputedStyle(grid)
      .gridTemplateColumns.split(' ')
      .filter((t) => t !== '').length
  })
}

test.describe('Admin Editor — keyboard navigation', () => {
  let saved: SavedDeckChange[] | null

  test.beforeEach(async ({ page }) => {
    saved = null
    await openDeckEditor(page, (changes) => (saved = changes))
  })

  test('Ctrl+Enter opens the add card modal and Ctrl+B focuses the action bar', async ({
    page,
  }) => {
    await page.keyboard.press('Control+Enter')
    await expect(page.locator('.search-modal input[type="text"]')).toBeVisible({ timeout: 5_000 })

    // The Scryfall-backend note is public-site-only; the admin search runs on
    // the local cache and shows no attribution.
    await expect(page.locator('.search-source-note')).toHaveCount(0)

    // Page-level shortcuts are suppressed while a dialog is open: Ctrl+B must
    // not pull focus out of the modal and into the bar behind it.
    await page.keyboard.press('Control+b')
    await expect(page.locator('.editor-action-bar .btn-add')).not.toBeFocused()
    await expect(page.locator('.search-modal input[type="text"]')).toBeVisible()

    // So Escape is the only thing that closes it — then focus can move to the bar.
    await page.keyboard.press('Escape')
    await expect(page.locator('.search-modal input[type="text"]')).toHaveCount(0, {
      timeout: 3_000,
    })

    await page.keyboard.press('Control+b')
    await expect(page.locator('.editor-action-bar .btn-add')).toBeFocused()

    // Arrow keys rove between the bar's buttons; Escape releases focus.
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('.editor-action-bar .btn-defaults')).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await expect(page.locator('.editor-action-bar .btn-add')).toBeFocused()

    // Roving wraps at both ends rather than stopping; the help button is last.
    await page.keyboard.press('ArrowLeft')
    await expect(page.locator('.editor-action-bar .btn-shortcuts')).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('.editor-action-bar .btn-add')).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(page.locator('.editor-action-bar .btn-add')).not.toBeFocused()

    // Focused bar button still activates on Enter.
    await page.keyboard.press('Control+b')
    await page.keyboard.press('Enter')
    await expect(page.locator('.search-modal input[type="text"]')).toBeVisible({ timeout: 5_000 })
  })

  test('Esc in the card search clears what was typed first, and closes only an empty search', async ({
    page,
  }) => {
    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Lightning')
    await expect(page.locator('.search-result-item').first()).toBeVisible({ timeout: 5_000 })

    await page.keyboard.press('Escape')
    await expect(searchInput).toHaveValue('')
    await expect(page.locator('.search-result-item')).toHaveCount(0)
    await expect(searchInput).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(searchInput).toHaveCount(0, { timeout: 3_000 })
  })

  test('a search answer that arrives after Esc does not fill the cleared search back in', async ({
    page,
  }) => {
    // Hold the autocomplete answer until Esc has cleared the box.
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/autocomplete*', async (route) => {
      await held
      await route.fallback()
    })
    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    const asked = page.waitForRequest('**/api/autocomplete*')
    await searchInput.fill('Lightning')
    await asked

    await page.keyboard.press('Escape')
    await expect(searchInput).toHaveValue('')
    const answered = page.waitForResponse('**/api/autocomplete*')
    release()
    await answered

    await expect(page.locator('.search-result-item')).toHaveCount(0)
    await expect(searchInput).toBeVisible()
  })

  test('? opens the shortcuts reference, except while typing', async ({ page }) => {
    const dialog = page.locator('.shortcuts-dialog')

    await page.keyboard.press('?')
    await expect(dialog).toBeVisible({ timeout: 5_000 })
    // The reference documents the bindings the editor actually implements,
    // down to the keys each one is spelled with.
    await expect(dialog.locator('.shortcuts-row', { hasText: 'Add a card' })).toContainText('Ctrl')
    const rowKeys = dialog
      .locator('.shortcuts-row', { hasText: 'Previous / next row' })
      .locator('kbd')
    await expect(rowKeys).toHaveText(['↑', '↓'])
    const qtyKeys = dialog
      .locator('.shortcuts-row', { hasText: 'Adjust the quantity to add' })
      .locator('kbd')
    await expect(qtyKeys).toHaveText(['+', '-'])

    await page.keyboard.press('Escape')
    await expect(dialog).not.toBeVisible({ timeout: 3_000 })

    // Typing ? into a field must insert the character, not open the dialog.
    await page.locator('.btn-defaults').click()
    const setsInput = page.locator('#defaults-sets')
    await setsInput.click()
    await page.keyboard.press('?')
    await expect(setsInput).toHaveValue('?')
    await expect(dialog).not.toBeVisible()

    // The action bar's help button opens the same dialog.
    await setsInput.fill('')
    await page.locator('.btn-shortcuts').click()
    await expect(dialog).toBeVisible({ timeout: 5_000 })
  })

  test('printing grid moves by card with ←/→ and by row with ↑/↓', async ({ page }) => {
    await page.keyboard.press('Control+Enter')
    await gotoPrintingStep(page, 'Lightning Bolt')

    const tiles = page.locator('.printing-select-grid > *')
    const highlighted = page.locator(
      '.printing-select-card--highlighted, .printing-no-printing--highlighted',
    )
    // The heading appears before the printings load: measure the columns only
    // once every tile ("No specific printing" plus each printing) is laid out,
    // or the grid is still absent or a single tile wide.
    await expect(tiles).toHaveCount(BOLT_PRINTINGS.length + 1)
    const columns = await gridColumns(page)
    expect(columns).toBeGreaterThan(1)

    // Highlight starts on the first tile ("No specific printing" for decks).
    await expect(tiles.nth(0)).toHaveClass(/--highlighted/)

    await page.keyboard.press('ArrowRight')
    await expect(tiles.nth(1)).toHaveClass(/--highlighted/)

    // Down moves a whole row from the current position, not one card.
    await page.keyboard.press('ArrowDown')
    await expect(tiles.nth(1 + columns)).toHaveClass(/--highlighted/)
    await expect(highlighted).toHaveCount(1)

    await page.keyboard.press('ArrowUp')
    await expect(tiles.nth(1)).toHaveClass(/--highlighted/)

    // Up from the first row clamps to the first tile rather than wrapping.
    await page.keyboard.press('ArrowUp')
    await expect(tiles.nth(0)).toHaveClass(/--highlighted/)

    // ←/→ clamp at the ends of the list too, rather than wrapping around.
    await page.keyboard.press('ArrowLeft')
    await expect(tiles.nth(0)).toHaveClass(/--highlighted/)
    for (let i = 0; i < BOLT_PRINTINGS.length + 2; i++) {
      await page.keyboard.press('ArrowRight')
    }
    await expect(tiles.last()).toHaveClass(/--highlighted/)
    await expect(highlighted).toHaveCount(1)
  })

  test('typing on the printing step filters the grid without focusing the box', async ({
    page,
  }) => {
    await page.keyboard.press('Control+Enter')
    await gotoPrintingStep(page, 'Lightning Bolt')

    const filter = page.locator('.printing-filter')
    const tiles = page.locator('.printing-select-grid > *')
    // "No specific printing" plus the eight mocked printings.
    await expect(tiles).toHaveCount(BOLT_PRINTINGS.length + 1)

    // Start with keyboard navigation, then just type: the collector query
    // builds in the filter box even though it never takes focus.
    await page.keyboard.press('ArrowRight')
    await page.keyboard.type('165')
    await expect(filter).toHaveValue('165')
    await expect(filter).not.toBeFocused()

    // A live query narrows the grid and hides the "No specific printing" tile,
    // and the highlight resets onto the first (only) match.
    await expect(tiles).toHaveCount(1)
    await expect(page.locator('.printing-no-printing')).toHaveCount(0)
    await expect(tiles.first()).toContainText('LEA #165')
    await expect(tiles.first()).toHaveClass(/--highlighted/)

    // Backspace erases from anywhere; typing into the box itself feeds the
    // same filter (161…168 all share the "16" prefix).
    await page.keyboard.press('Backspace')
    await expect(filter).toHaveValue('16')
    await expect(tiles).toHaveCount(BOLT_PRINTINGS.length)
    await filter.fill('161')
    await expect(tiles).toHaveCount(1)

    // Escape clears the query — even while the box is focused from fill() —
    // and keeps the dialog on the printing step.
    await page.keyboard.press('Escape')
    await expect(filter).toHaveValue('')
    await expect(tiles).toHaveCount(BOLT_PRINTINGS.length + 1)
    await expect(page.locator('.modal-heading-flex')).toContainText('Select a printing')

    // Arrows still drive the grid between unfocused keystrokes (drop the box's
    // focus first, so typing exercises the document capture, not the input),
    // and Enter commits the highlighted printing of the narrowed list.
    await page.locator('.modal-heading-flex').click()
    await page.keyboard.type('16')
    await expect(tiles).toHaveCount(BOLT_PRINTINGS.length)
    await page.keyboard.press('ArrowRight')
    await expect(tiles.nth(1)).toHaveClass(/--highlighted/)
    await page.keyboard.type('5')
    await expect(filter).toHaveValue('165')
    await expect(tiles).toHaveCount(1)
    await expect(tiles.first()).toHaveClass(/--highlighted/)
    await page.keyboard.press('Enter')
    await expect(page.locator('.modal-heading-flex')).toHaveCount(0, { timeout: 5_000 })
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })

  test('Enter on a search result opens the printing step without committing', async ({ page }) => {
    // The printings are held so the step is open before they land. Neither the
    // Enter that chose the result (the printing step's handler is armed by that
    // very keystroke) nor a fresh Enter while the printings load may commit
    // anything: the step has no grid yet, so there is no cell to commit, not
    // even "No specific printing".
    const printings = await holdRoute(page, '**/api/card-printings*')
    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await searchInput.fill('Lightning Bolt')
    await expect(page.locator('.search-result-item', { hasText: 'Lightning Bolt' })).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')

    await expect(page.locator('.modal-heading-flex')).toContainText('Select a printing')
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.getByText('Loading printings…')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page.locator('.modal-heading-flex')).toContainText('Select a printing')
    await expect(page.locator('.changes-badge')).toHaveCount(0)

    printings.release()
    // ArrowDown chose the second result, Lightning Helix, and its one printing.
    await expect(page.locator('.printing-select-card')).toHaveCount(1)
    await expect(page.locator('.changes-badge')).toHaveCount(0)
    await expect(page.locator('.card-item')).toHaveCount(1)

    // The positive control: a fresh Enter on the step does commit.
    await page.keyboard.press('Enter')
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })

  test('Enter on the finish/condition step adds the card', async ({ page }) => {
    // Both finishes are available, so the flow stops for confirmation.
    await page.keyboard.press('Control+Enter')
    await gotoFinishCondition(page, 'Lightning Helix')

    // Focus lands on the pre-selected finish, so ←/→ change the selection.
    const finishRadios = page.locator('.finish-condition-grid input[name="finish"]')
    await expect(finishRadios.first()).toBeFocused({ timeout: 5_000 })
    await page.keyboard.press('ArrowRight')
    await expect(finishRadios.nth(1)).toBeChecked()

    // Enter commits without reaching for the Add Card button.
    await page.keyboard.press('Enter')
    await expect(page.locator('.modal-heading-flex')).toHaveCount(0, { timeout: 5_000 })
    await expect(page.locator('.card-item', { hasText: 'Lightning Helix' })).toBeVisible({
      timeout: 5_000,
    })
    await expect(page.locator('.changes-badge')).toHaveText('1')
  })

  test('Add Another Card commits and restarts the search instead of closing', async ({ page }) => {
    const searchInput = page.locator('.search-modal input[type="text"]')

    await page.keyboard.press('Control+Enter')
    await gotoFinishCondition(page, 'Lightning Helix')

    // Both commit buttons advertise their shortcut in a corner chip.
    const addCard = page.locator('.add-card-actions button', { hasText: /^Add Card/ })
    const addAnother = page.locator('.add-card-actions button', { hasText: 'Add Another Card' })
    await expect(addCard.locator('kbd')).toHaveText(['Enter'])
    await expect(addAnother.locator('kbd')).toHaveText(['Ctrl', 'Enter'])

    // Clicking Add Another Card records the add but reopens a blank search step.
    await addAnother.click()
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await expect(searchInput).toHaveValue('')
    await expect(page.locator('.changes-badge')).toHaveText('1')

    // Ctrl+Enter does the same from the keyboard.
    await gotoFinishCondition(page, 'Lightning Helix')
    await page.keyboard.press('Control+Enter')
    await expect(searchInput).toBeVisible({ timeout: 5_000 })
    await expect(searchInput).toHaveValue('')

    // Both adds landed once the modal is dismissed: two change events, and the
    // card is on the list.
    await page.keyboard.press('Escape')
    await expect(searchInput).toHaveCount(0, { timeout: 3_000 })
    await expect(page.locator('.changes-badge')).toHaveText('2')
    await expect(page.locator('.card-item', { hasText: 'Lightning Helix' })).toBeVisible({
      timeout: 5_000,
    })
  })

  test('the quantity ticker adds that many copies of the chosen printing', async ({ page }) => {
    await page.keyboard.press('Control+Enter')
    await gotoFinishCondition(page, 'Lightning Helix')

    const ticker = page.locator('#add-card-qty')
    const qty = ticker.locator('.qty-val')
    await expect(qty).toHaveText('1')

    // +/- adjust from anywhere in the step (focus is still on the finish radio),
    // and the value floors at one.
    await page.keyboard.press('+')
    await page.keyboard.press('+')
    await expect(qty).toHaveText('3')
    await page.keyboard.press('-')
    await page.keyboard.press('-')
    await page.keyboard.press('-')
    await expect(qty).toHaveText('1')

    // ↓ walks the step's groups (finish → condition → quantity); once the ticker
    // holds focus, ←/→ adjust it. The walk starts from the finish group, which
    // the step focuses on entry.
    await expect(page.locator('.finish-condition-grid input[name="finish"]').first()).toBeFocused({
      timeout: 5_000,
    })
    await page.keyboard.press('ArrowDown')
    await expect(
      page.locator('.finish-condition-grid input[name="condition"]:checked'),
    ).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(ticker).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await expect(qty).toHaveText('3')
    await page.keyboard.press('ArrowLeft')
    await expect(qty).toHaveText('2')

    // The commit button reflects the count, and adding lands both copies on the
    // one deck entry as two change events.
    await expect(
      page.locator('.add-card-actions button', { hasText: /^Add Card/ }).locator('.btn-qty-badge'),
    ).toHaveText('×2')
    await page.keyboard.press('Enter')
    await expect(page.locator('.modal-heading-flex')).toHaveCount(0, { timeout: 5_000 })

    const helix = page.locator('.card-item', { hasText: 'Lightning Helix' })
    await expect(helix).toHaveCount(1)
    await expect(helix.locator('.qty-badge')).toHaveText('2x')
    await expect(page.locator('.changes-badge')).toHaveText('2')

    // A deck folds the copies onto one entry, so both adds carry the same card ID.
    await page.locator('.btn-save').click()
    await expect.poll(() => saved?.length).toBe(2)
    const ids = saved!.map((c) => c.cardId)
    expect(ids[0]).toBeDefined()
    expect(ids[0]).toBe(ids[1])
  })

  test('a failed suggestions request keeps the previous suggestions', async ({ page }) => {
    let failing = false
    await page.route('**/api/autocomplete*', (route) =>
      failing ? route.abort() : route.fallback(),
    )
    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await searchInput.fill('Lightning')
    await expect(page.locator('.search-result-item')).toHaveCount(2)

    failing = true
    const logged = page.waitForEvent('console', (message) =>
      message.text().includes('Could not load card name suggestions:'),
    )
    await searchInput.fill('Lightning Bo')
    await logged
    await expect(page.locator('.search-result-item')).toHaveCount(2)
    // The kept suggestions still work: ↓ and Enter open the first one.
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(page.locator('.modal-heading-flex')).toContainText(
      'Select a printing for Lightning Bolt',
    )
  })

  test('a search typed and then closed does not fire into the next opening', async ({ page }) => {
    // A real debounce, so the first search is still waiting when the dialog closes.
    await page.evaluate(() => {
      ;(window as unknown as SearchDebounceOverride).__ritualSearchDebounceMs__ = 400
    })
    const asked: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/autocomplete') asked.push(url.searchParams.get('q') ?? '')
    })
    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await searchInput.fill('Lightning Bo')
    // Dismiss through the backdrop, the dialog's own close control.
    await page.mouse.click(5, 5)
    await expect(searchInput).toHaveCount(0)

    await page.keyboard.press('Control+Enter')
    await searchInput.fill('Lightning He')
    // The next opening's own search is asked for (armed after the first one,
    // so the first would have fired by now) ...
    await expect.poll(() => asked).toContain('Lightning He')
    await expect(page.locator('.search-result-item')).toHaveCount(2)
    // ... and the closed one never was.
    expect(asked).not.toContain('Lightning Bo')
  })

  test('each opening, and Add Another Card, starts from a fresh search', async ({ page }) => {
    const searchInput = page.locator('.search-modal input[type="text"]')
    const heading = page.locator('.modal-heading-flex')
    await page.keyboard.press('Control+Enter')
    await gotoPrintingStep(page, 'Lightning Bolt')
    // Escape with no filter typed closes the dialog from the printing step.
    await page.keyboard.press('Escape')
    await expect(heading).toHaveCount(0)

    await page.keyboard.press('Control+Enter')
    await expect(searchInput).toBeVisible()
    await expect(searchInput).toHaveValue('')
    await expect(page.locator('.search-result-item')).toHaveCount(0)
    await expect(heading).toHaveCount(0)

    // Add Another Card after a foil pick: a blank search, and nonfoil again.
    await gotoFinishCondition(page, 'Lightning Helix')
    await page.locator('.search-modal input[name="finish"][value="foil"]').check()
    await page.locator('.add-card-actions button', { hasText: 'Add Another Card' }).click()
    await expect(searchInput).toHaveValue('')
    await expect(page.locator('.search-result-item')).toHaveCount(0)
    await gotoFinishCondition(page, 'Lightning Helix')
    await expect(page.locator('.search-modal input[name="finish"][value="nonfoil"]')).toBeChecked()
  })

  test('a printings lookup the API refuses shows the failure, not an empty grid', async ({
    page,
  }) => {
    // The refusal as the route sends it: an error status with its message body.
    await fulfillJson(
      page,
      '**/api/card-printings*',
      {
        success: false,
        printings: [],
        message: '"name" is required.',
        messageKey: 'admin.api.field.required',
        messageParams: { field: 'name' },
      },
      { status: 400 },
    )
    await page.keyboard.press('Control+Enter')
    await gotoPrintingStep(page, 'Lightning Bolt')
    await expect(page.locator('.search-modal .load-failed')).toContainText(
      'Could not load the printings for this card.',
    )
    await expect(page.locator('.printing-no-printing')).toHaveCount(0)
  })
})

test.describe('Admin Editor — add card with Card Kingdom quotes', () => {
  test.beforeEach(async ({ page }) => {
    // Card Kingdom in view, so the printing step asks for buylist quotes.
    await mockConfigApi(page, {
      defaultPriceSource: 'cardkingdom',
      priceSources: ['tcgplayer', 'cardkingdom'],
    })
    await fulfillJson(
      page,
      '**/api/buylist/quotes',
      {
        success: true,
        buyer: 'cardkingdom',
        quotes: {},
        feedCreatedAt: '2026-08-04 06:06:09',
        feedRetrievedAt: 1785850800000,
        stale: false,
        productCount: 1,
      },
      { method: 'POST' },
    )
    await openDeckEditor(page)
  })

  test('picking a suggestion shows the printing step at once while its printings load', async ({
    page,
  }) => {
    const printings = await holdRoute(page, '**/api/card-printings?name=Lightning%20Helix*')
    await page.keyboard.press('Control+Enter')
    const searchInput = page.locator('.search-modal input[type="text"]')
    await searchInput.fill('Lightning')
    await page.locator('.search-result-item', { hasText: 'Lightning Helix' }).click()
    await expect(page.locator('.modal-heading-flex')).toContainText(
      'Select a printing for Lightning Helix',
    )
    await expect(page.getByText('Loading printings…')).toBeVisible()
    // Card Kingdom is in view: the landed printings are asked for quotes.
    const quoted = page.waitForRequest('**/api/buylist/quotes')
    printings.release()
    await quoted
    await expect(page.locator('.printing-select-card')).toHaveCount(1)
  })
})
