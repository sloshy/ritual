import type { Page } from '@playwright/test'
import { test, expect } from '../helpers/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { HISTORY_DETAIL_URLS, HISTORY_SAVE_URLS, mockChangeHistoryApi } from '../helpers/mock-admin'
import { expectSameNode, markNode } from '../helpers/node-identity'
import { holdRoute } from '../helpers/hold'
import { failFirst } from '../helpers/fail-first'
import { apiMessage } from '../../../src/api/result'

type SaveBody = {
  sets: { timestamp: string; lines: string[]; events: unknown[]; trailing?: string[] }[]
}

// The mocked sets are stamped at midnight UTC; pinning the zone keeps their
// rendered dates from sliding a day under a host west of Greenwich.
test.use({ timezoneId: 'UTC' })

/** The mocked sets' headings as the page renders them (en-US, UTC). */
const JAN = 'January 1, 2026'
const FEB = 'February 1, 2026'
/** The binder's one set, which the deck does not have. */
const MAR = 'March 15, 2026'

const DECK = 'deck:history-deck'
const BINDER = 'collection:history-binder'

test.describe('Change History page', () => {
  test.beforeEach(async ({ page }) => {
    await gotoAdminDashboard(page)
  })

  async function openHistoryPage(page: Page): Promise<void> {
    await page.locator('.admin-nav-item:has-text("Change History")').click()
    await expect(page.locator('.section-heading')).toContainText('Change History')
  }

  async function openDeckHistory(page: Page): Promise<void> {
    await openHistoryPage(page)
    await page.locator('#history-list-select').selectOption(DECK)
    await expect(page.locator('.history-set')).toHaveCount(2)
  }

  /** Delete the deck's older set, leaving the February one. */
  async function deleteOlderSet(page: Page): Promise<void> {
    await page
      .locator('.history-set', { hasText: JAN })
      .locator('button:has-text("Delete")')
      .click()
    await expect(page.locator('.history-set')).toHaveCount(1)
  }

  test('picking a second list while the first loads shows the second', async ({ page }) => {
    await mockChangeHistoryApi(page)
    const deckLoad = await holdRoute(page, HISTORY_DETAIL_URLS.deck)
    await openHistoryPage(page)

    const select = page.locator('#history-list-select')
    await select.selectOption(DECK)
    await deckLoad.arrived
    // The picker moves at once, while the deck's history is still loading.
    await expect(select).toHaveValue(DECK)
    await select.selectOption(BINDER)
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.history-set')).toContainText(MAR)

    // The deck's answer lands after the binder's.
    const deckAnswered = page.waitForResponse((resp) =>
      resp.url().endsWith('/api/history/deck/history-deck'),
    )
    deckLoad.release()
    await (await deckAnswered).finished()
    // Make the page act once more, so a late write would have painted.
    await page.locator('.history-set-main').click()
    await expect(page.locator('.history-line')).toContainText('Llanowar Elves')

    await expect(select).toHaveValue(BINDER)
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.history-sets')).not.toContainText(FEB)
    await expect(page.locator('.history-sets')).not.toContainText(JAN)
  })

  test('a failed history load shows the error; another pick and Try again both recover', async ({
    page,
  }) => {
    await mockChangeHistoryApi(page)
    const reads = await failFirst(page, HISTORY_DETAIL_URLS.deck, { times: 2 })
    await openHistoryPage(page)

    const select = page.locator('#history-list-select')
    await select.selectOption(DECK)
    await expect(page.locator('.load-failed')).toContainText('Failed to load History Deck')
    await expect(page.locator('.btn-defaults')).toHaveCount(0)

    // Another pick recovers.
    await select.selectOption(BINDER)
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.history-set')).toContainText(MAR)
    await expect(page.locator('.load-failed')).toHaveCount(0)
    await expect(page.locator('.btn-defaults')).toBeVisible()

    // The deck fails once more; Try again recovers the same list.
    await select.selectOption(DECK)
    await expect(page.locator('.load-failed')).toContainText('Failed to load History Deck')
    expect(reads.reads()).toBe(2)
    await page.locator('.load-failed button:has-text("Try again")').click()
    await expect(page.locator('.history-set')).toHaveCount(2)
    await expect(page.locator('.load-failed')).toHaveCount(0)
    await expect(page.locator('.btn-defaults')).toBeVisible()
    expect(reads.reads()).toBe(3)

    // Picking another list still works.
    await select.selectOption(BINDER)
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.history-set')).toContainText(MAR)
  })

  test('a failed list load shows the failure, and Try again brings up the picker', async ({
    page,
  }) => {
    await mockChangeHistoryApi(page)
    await failFirst(page, '**/api/lists')
    await openHistoryPage(page)

    await expect(page.locator('.load-failed')).toContainText('Failed to load lists')
    await expect(page.locator('#history-list-select')).toHaveCount(0)

    await page.locator('.load-failed button:has-text("Try again")').click()
    await page.locator('#history-list-select').selectOption(DECK)
    await expect(page.locator('.history-set')).toHaveCount(2)
    await expect(page.locator('.load-failed')).toHaveCount(0)
  })

  test('after a save the page shows what the server stored and edits are locked while saving', async ({
    page,
  }) => {
    await mockChangeHistoryApi(page)
    await openDeckHistory(page)
    let detailReads = 0
    page.on('request', (request) => {
      if (request.method() === 'GET' && request.url().endsWith('/api/history/deck/history-deck'))
        detailReads += 1
    })
    const save = await holdRoute(page, HISTORY_SAVE_URLS.deck, { method: 'POST' })

    await deleteOlderSet(page)
    await page.locator('.btn-save').click()
    await save.arrived

    const remaining = page.locator('.history-set')
    await expect(page.locator('.btn-save')).toHaveText('Saving...')
    await expect(page.locator('.btn-save')).toBeDisabled()
    await expect(remaining.locator('button:has-text("Delete")')).toBeDisabled()
    await expect(remaining.locator('button:has-text("Edit time")')).toBeDisabled()
    await expect(page.locator('.btn-changes:has-text("Undo")')).toBeDisabled()
    await expect(page.locator('.btn-defaults')).toBeDisabled()
    await expect(page.locator('.history-toolbar-actions .btn-danger')).toBeDisabled()
    await expect(page.locator('#history-list-select')).toBeDisabled()

    save.release()
    await expect(page.locator('.alert-success')).toHaveText('Saved 1 change set.')
    await expect(page.locator('#history-list-select')).toBeEnabled()
    await expect(page.locator('.btn-save')).toHaveText('Save')
    await expect(page.locator('.btn-save')).toBeDisabled()
    await expect(remaining).toHaveCount(1)
    await expect(remaining).toContainText(FEB)
    // The baseline is the stored history: no "2 → 1" summary, nothing to undo.
    await expect(page.locator('.history-summary')).toHaveCount(0)
    await expect(page.locator('.btn-changes:has-text("Undo")')).toBeDisabled()
    await expect(remaining.locator('button:has-text("Delete")')).toBeEnabled()
    expect(detailReads, 'the save re-read the list').toBe(1)
  })

  test('a refused save shows the server’s words and keeps the edits', async ({ page }) => {
    await mockChangeHistoryApi(page)
    await openDeckHistory(page)
    await failFirst(page, HISTORY_SAVE_URLS.deck, {
      method: 'POST',
      status: 400,
      body: { success: false, ...apiMessage('admin.api.history.lineInvalid') },
    })

    await deleteOlderSet(page)
    await page.locator('.btn-save').click()

    await expect(page.locator('.alert-error')).toHaveText(
      'Every change line must start with "- " and be a single line',
    )
    await expect(page.locator('.alert-success')).toHaveCount(0)
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.history-summary')).toContainText('2 → 1')
    await expect(page.locator('.btn-save')).toBeEnabled()
  })

  test('a history that changed elsewhere refuses the save, keeps the edits and offers to reload', async ({
    page,
  }) => {
    const history = await mockChangeHistoryApi(page)
    await openDeckHistory(page)
    await deleteOlderSet(page)
    history.recordInDeck({
      timestamp: '2026-04-01T00:00:00.000Z',
      lines: ['- Added "Opt" &3'],
      events: [{ id: 'e', timestamp: 0, action: 'add', cardName: 'Opt', cardId: 3 }],
    })
    await page.locator('.btn-save').click()

    const conflict = page.locator('.history-conflict')
    await expect(conflict).toContainText('nothing was saved')
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.btn-save')).toBeEnabled()

    // Going back to what was loaded does not make it current, so the offer stays.
    await page.locator('.btn-changes:has-text("Undo")').click()
    await expect(page.locator('.history-set')).toHaveCount(2)
    await expect(conflict).toBeVisible()
    await deleteOlderSet(page)

    // Reloading asks first; Cancel keeps the edits.
    const dialog = page.locator('.modal-shell[open]')
    await conflict.locator('button:has-text("Reload")').click()
    await expect(dialog).toContainText('Discard unsaved changes?')
    await dialog.locator('button:has-text("Cancel")').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('.history-set')).toHaveCount(1)

    // The dialog closes at once, and nothing can be edited until the answer lands.
    const load = await holdRoute(page, HISTORY_DETAIL_URLS.deck)
    await conflict.locator('button:has-text("Reload")').click()
    await dialog.locator('button:has-text("Discard")').click()
    await load.arrived
    await expect(dialog).toHaveCount(0)
    await expect(conflict.locator('button:has-text("Reload")')).toBeDisabled()
    await expect(page.locator('.btn-save')).toBeDisabled()
    load.release()
    await expect(page.locator('.history-set')).toHaveCount(3)
    await expect(page.locator('.history-set').first()).toContainText('April 1, 2026')
    await expect(conflict).toHaveCount(0)

    // The edits now build on the stored version, so they save.
    await page
      .locator('.history-set', { hasText: JAN })
      .locator('button:has-text("Delete")')
      .click()
    await page.locator('.btn-save').click()
    await expect(page.locator('.alert-success')).toHaveText('Saved 2 change sets.')
    await expect(page.locator('.history-set')).toHaveCount(2)
  })

  test('Discard after a conflict loads the stored history', async ({ page }) => {
    const history = await mockChangeHistoryApi(page)
    await openDeckHistory(page)
    await deleteOlderSet(page)
    history.recordInDeck({
      timestamp: '2026-04-01T00:00:00.000Z',
      lines: ['- Added "Opt" &3'],
      events: [],
    })
    await page.locator('.btn-save').click()
    await expect(page.locator('.history-conflict')).toBeVisible()

    await page.locator('.history-toolbar-actions .btn-danger').click()
    await page.locator('.modal-shell[open] button:has-text("Discard")').click()
    await expect(page.locator('.history-set')).toHaveCount(3)
    await expect(page.locator('.history-conflict')).toHaveCount(0)
  })

  test('a failed re-read after a save shows the failure, and Try again shows what was stored', async ({
    page,
  }) => {
    await mockChangeHistoryApi(page)
    await openDeckHistory(page)
    // Installed after the first load, so the save's re-read is the request that fails.
    const reads = await failFirst(page, HISTORY_DETAIL_URLS.deck)

    await deleteOlderSet(page)
    await page.locator('.btn-save').click()

    await expect(page.locator('.load-failed')).toContainText('Failed to load History Deck')
    // Only Rewrite reads the history; the other actions stay, disabled.
    await expect(page.locator('.btn-defaults')).toHaveCount(0)
    await expect(page.locator('.btn-save')).toBeDisabled()
    await expect(page.locator('.btn-changes:has-text("Undo")')).toBeDisabled()
    await expect(page.locator('.history-toolbar-actions .btn-danger')).toBeDisabled()
    await expect(page.locator('.alert-success')).toBeVisible()
    await expect(page.locator('.history-set')).toHaveCount(0)
    expect(reads.reads()).toBe(1)

    await page.locator('.load-failed button:has-text("Try again")').click()
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.history-set')).toContainText(FEB)
    await expect(page.locator('.load-failed')).toHaveCount(0)
    await expect(page.locator('.btn-save')).toBeDisabled()
    expect(reads.reads()).toBe(2)

    // Rewrite is back, and the edit controls work.
    await expect(page.locator('.btn-defaults')).toBeVisible()
    await page.locator('.history-set button:has-text("Delete")').click()
    await expect(page.locator('.history-set')).toHaveCount(0)
    await expect(page.locator('.btn-save')).toBeEnabled()
  })

  test('an unsaved edit asks before leaving the page, and Cancel keeps it', async ({ page }) => {
    await mockChangeHistoryApi(page)
    await openDeckHistory(page)
    await deleteOlderSet(page)

    await page.locator('.admin-nav-item:has-text("Dashboard")').click()
    const dialog = page.locator('.modal-shell[open]')
    await expect(dialog).toContainText('Discard unsaved changes?')
    await dialog.locator('button:has-text("Cancel")').click()

    await expect(page.locator('.section-heading')).toContainText('Change History')
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.btn-save')).toBeEnabled()
  })

  test('an unsaved edit asks before picking another list; Discard drops it', async ({ page }) => {
    await mockChangeHistoryApi(page)
    await openDeckHistory(page)
    await deleteOlderSet(page)

    const select = page.locator('#history-list-select')
    const dialog = page.locator('.modal-shell[open]')
    await select.selectOption(BINDER)
    await expect(dialog).toContainText('Discard unsaved changes?')
    await dialog.locator('button:has-text("Cancel")').click()
    await expect(dialog).toHaveCount(0)
    await expect(select).toHaveValue(DECK)
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.history-set')).toContainText(FEB)
    await expect(page.locator('.btn-save')).toBeEnabled()

    await select.selectOption(BINDER)
    await dialog.locator('button:has-text("Discard")').click()
    await expect(select).toHaveValue(BINDER)
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.history-set')).toContainText(MAR)

    // The deck's edits were dropped: it shows its stored two sets.
    await select.selectOption(DECK)
    await expect(page.locator('.history-set')).toHaveCount(2)
    await expect(page.locator('.btn-save')).toBeDisabled()
  })

  test('shows each set’s time in words, keeping the exact stamp in its tooltip', async ({
    page,
  }) => {
    await mockChangeHistoryApi(page)
    await openDeckHistory(page)

    const newest = page.locator('.history-set-time').first()
    // The connector between date and time varies by ICU version.
    await expect(newest).toHaveText(/^February 1, 2026\b.*12:00\sAM$/)
    await expect(newest).toHaveAttribute('title', '2026-02-01T00:00:00.000Z')
    await expect(page.locator('.history-sets')).not.toContainText('T00:00:00')
  })

  test('deletes a change set, then undo restores it', async ({ page }) => {
    await mockChangeHistoryApi(page)
    await openDeckHistory(page)

    // Delete the older set; one row remains and the summary reflects 2 → 1.
    await deleteOlderSet(page)
    await expect(page.locator('.history-set')).toContainText(FEB)
    await expect(page.locator('.history-summary')).toContainText('2 → 1')

    // Undo brings the deleted set back.
    await page.locator('.btn-changes:has-text("Undo")').click()
    await expect(page.locator('.history-set')).toHaveCount(2)
  })

  test('a save git could not push is saved, with a warning that stays until it is closed', async ({
    page,
  }) => {
    await mockChangeHistoryApi(page, undefined, {
      gitWarning: apiMessage('admin.api.git.pushFailed', { reason: 'Could not resolve host' }),
    })
    await openDeckHistory(page)
    await deleteOlderSet(page)
    await page.locator('.btn-save').click()

    const warning = page.locator('.git-warning')
    await expect(warning).toContainText('the push failed')
    await expect(warning).toContainText('Could not resolve host')
    // The save itself landed: its success line shows and nothing is left to save.
    await expect(page.locator('.alert-success')).toBeVisible()
    await expect(page.locator('.btn-save')).toBeDisabled()

    // What was not pushed stays so on the next page.
    await page.locator('.admin-nav-item:has-text("Dashboard")').click()
    await expect(page.locator('#history-list-select')).toHaveCount(0)
    await expect(warning).toBeVisible()
    await warning.locator('button').click()
    await expect(warning).toHaveCount(0)
  })

  test('saves the edited history to the changelog', async ({ page }) => {
    let saved: SaveBody | null = null
    await mockChangeHistoryApi(page, (body) => {
      saved = body as SaveBody
    })
    await openDeckHistory(page)

    await deleteOlderSet(page)
    await page.locator('.btn-save').click()

    await expect.poll(() => saved).not.toBeNull()
    expect(saved!.sets).toHaveLength(1)
    expect(saved!.sets[0]!.timestamp).toBe('2026-02-01T00:00:00.000Z')
    // The set's events are echoed back with it, so the block is rewritten intact.
    expect(saved!.sets[0]!.events).toHaveLength(1)
  })

  test('shows preserved hand-written text under its set and round-trips it on save', async ({
    page,
  }) => {
    let saved: SaveBody | null = null
    await mockChangeHistoryApi(page, (body) => {
      saved = body as SaveBody
    })
    await openDeckHistory(page)

    // Expanding the older set shows its change lines and its preserved prose.
    const older = page.locator('.history-set', { hasText: JAN })
    await older.locator('.history-set-main').click()
    await expect(older.locator('.history-trailing-line')).toHaveText([
      'NOTE: the FNM tuning session.',
    ])

    // An unrelated edit (delete the other set) then save must echo the prose back.
    await page
      .locator('.history-set', { hasText: FEB })
      .locator('button:has-text("Delete")')
      .click()
    await page.locator('.btn-save').click()
    await expect.poll(() => saved).not.toBeNull()
    expect(saved!.sets).toHaveLength(1)
    expect(saved!.sets[0]!.trailing).toEqual(['NOTE: the FNM tuning session.'])
  })

  test('combine shows an empty state when the only other set is a prose-only one', async ({
    page,
  }) => {
    await mockChangeHistoryApi(page, undefined, { proseOnlyOlderSet: true })
    await openDeckHistory(page)

    await page
      .locator('.history-set', { hasText: FEB })
      .locator('button:has-text("Combine")')
      .click()
    await expect(page.locator('.history-combine-option')).toHaveCount(0)
    await expect(page.locator('.history-combine-list')).toContainText(
      'No other set can be combined',
    )
    await page.locator('.modal-panel--prompt button:has-text("Cancel")').click()
    await expect(page.locator('.history-set')).toHaveCount(2)
  })

  test('combines one change set into another', async ({ page }) => {
    await mockChangeHistoryApi(page)
    await openDeckHistory(page)

    // Combine into the 2026-02-01 set; it absorbs the 2026-01-01 set's entries.
    await page
      .locator('.history-set', { hasText: FEB })
      .locator('button:has-text("Combine")')
      .click()
    await page.locator('.history-combine-option', { hasText: JAN }).click()

    const remaining = page.locator('.history-set')
    await expect(remaining).toHaveCount(1)
    await expect(remaining).toContainText(FEB)
    await expect(remaining).toContainText('2 changes')

    // Expanding shows both merged change lines, ordered oldest-set-first: the
    // 2026-01-01 "Sol Ring" entry sits above the newer 2026-02-01 "Mana Crypt".
    await remaining.locator('.history-set-main').click()
    const lines = remaining.locator('.history-line')
    await expect(lines).toHaveCount(2)
    await expect(lines.nth(0)).toContainText('Sol Ring')
    await expect(lines.nth(1)).toContainText('Mana Crypt')
  })

  test('rewrites history with defaults', async ({ page }) => {
    let saved: SaveBody | null = null
    await mockChangeHistoryApi(page, (body) => {
      saved = body as SaveBody
    })
    await openDeckHistory(page)

    await page.locator('.btn-defaults:has-text("Rewrite with defaults")').click()
    await page.locator('.modal-panel button:has-text("Rewrite")').click()

    // A single set replaces the two, holding the two default change lines.
    await expect(page.locator('.history-set')).toHaveCount(1)
    await expect(page.locator('.history-set')).toContainText('2 changes')

    await page.locator('.btn-save').click()
    await expect.poll(() => saved).not.toBeNull()
    expect(saved!.sets).toHaveLength(1)
    expect(saved!.sets[0]!.lines).toHaveLength(2)
    // The rewritten set carries the default events beside its rendered lines.
    expect(saved!.sets[0]!.events).toHaveLength(2)
    // The rewritten set is stamped "now" — a well-formed ISO-8601 timestamp.
    expect(saved!.sets[0]!.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)
  })

  test('edits a change set timestamp and re-sorts', async ({ page }) => {
    await mockChangeHistoryApi(page)
    await openDeckHistory(page)

    await page
      .locator('.history-set', { hasText: JAN })
      .locator('button:has-text("Edit time")')
      .click()
    await page.locator('#text-prompt-input').fill('2026-03-01T00:00:00.000Z')
    await page.locator('.text-prompt button:has-text("Update")').click()

    // The retimed set sorts to the top (newest first).
    await expect(page.locator('.history-set').first()).toContainText('March 1, 2026')
  })

  test('reopening the time prompt during its exit seeds the new set’s stamp into the same field', async ({
    page,
  }) => {
    await mockChangeHistoryApi(page)
    await openDeckHistory(page)

    await page
      .locator('.history-set', { hasText: JAN })
      .locator('button:has-text("Edit time")')
      .click()
    const input = page.locator('#text-prompt-input')
    await input.fill('not a time')
    await markNode(input)

    // Cancel, then ask for the other set's time before the exit animation
    // ends. The closing dialog is still modal, so the page behind it is inert
    // to pointer input and the second click is dispatched from script.
    const probe = await page.evaluate(async (feb): Promise<ReopenProbe> => {
      const dialog = document.querySelector<HTMLDialogElement>('dialog:has(#text-prompt-input)')
      if (!dialog) throw new Error('no time prompt dialog')
      const cancel = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')
      if (!cancel) throw new Error('no Cancel button')
      cancel.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      const closing = dialog.classList.contains('is-closing')
      const set = [...document.querySelectorAll('.history-set')].find((s) =>
        s.textContent?.includes(feb),
      )
      const edit = [...(set?.querySelectorAll('button') ?? [])].find(
        (b) => b.textContent === 'Edit time',
      )
      if (!edit) throw new Error('no Edit time button on the February set')
      const stillOpen = dialog.open
      edit.click()
      return { closing, stillOpen }
    }, FEB)
    expect(probe.closing, 'the Cancel click started the exit animation').toBe(true)
    expect(probe.stillOpen, 'the reopen landed within the exit animation').toBe(true)

    const dialog = page.locator('dialog:has(#text-prompt-input)')
    await expect(dialog).toHaveAttribute('open', '')
    await expect(dialog).not.toHaveClass(/is-closing/)
    await expect(input).toHaveValue('2026-02-01T00:00:00.000Z')
    // The content stayed mounted through the exit.
    await expectSameNode(input)
  })
})

/** What the script that closes and reopens the prompt saw between the two clicks. */
type ReopenProbe = { closing: boolean; stillOpen: boolean }
