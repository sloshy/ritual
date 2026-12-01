import { test, expect } from '../helpers/test'
import type { Page } from '@playwright/test'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { fulfillJson } from '../helpers/fulfill'
import { openAdminPage, openListEditor, selectList } from '../helpers/editor-nav'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import {
  expectNotReloaded,
  expectPseudo,
  failPseudoDictionary,
  holdPseudoDictionary,
  languageSelect,
  markPage,
  offerLocales,
  PSEUDO_LOCALE,
  pseudoCatalog,
  pseudoString,
  setLocale,
  storedLocale,
} from '../helpers/i18n'
import {
  emitStreamConnectionError,
  emitStreamEvent,
  mockCollectionsApi,
  mockCollectionSyncApi,
  mockDeckSyncApi,
  mockDecksApi,
  mockAuditLogApi,
  cacheRefreshDownloadFrame,
  mockBuylistApi,
  mockCacheRefreshApi,
  mockConfigApi,
  mockImportChangesApi,
  mockImportCsvApi,
  mockMoveCardsApi,
  MOCK_SYNC_COLLECTION_LISTS,
  mockSyncDecks,
  mockStatusApi,
  mockTotpApi,
  skippedLineWarning,
  unreadableLinesFrame,
  serveConfigApi,
} from '../helpers/mock-admin'
import { localeTag } from '../../../src/i18n/locale-tag-message'
import { apiMessage } from '../../../src/api/result'
import { MALFORMED_MOVE_BUNDLE, MALFORMED_MOVE_ENGLISH } from '../../helpers/change-problem'
import type { DeckSyncRunResponse } from '../../../src/admin/api/deck-sync'
import { renderSyncSummaryEnglish, type SyncSummary } from '../../../src/admin/api/sync-summary'
import { csvRowWarningMessage } from '../../../src/importers/csv'
import {
  joinSyncMessages,
  prefixedFields,
  reasonFields,
  syncDuration,
  syncElapsed,
  syncMessage,
  syncRef,
} from '../../../src/sync/message'

/** A two-list change bundle the Import Changes page previews and applies. */
const IMPORT_BUNDLE = {
  format: 'ritual-change-bundle',
  version: 1,
  moves: [],
  exportedAt: '2026-06-04T00:00:00.000Z',
  lists: [
    {
      kind: 'deck',
      slug: 'my-deck',
      name: 'My Deck',
      changes: [{ id: 'a1', timestamp: 1, action: 'add', cardName: 'Counterspell' }],
    },
    {
      kind: 'collection',
      slug: 'binder',
      name: 'Binder',
      changes: [{ id: 'a2', timestamp: 2, action: 'add', cardName: 'Sol Ring' }],
    },
  ],
}

/**
 * Switching the admin's UI language at runtime — the twin of
 * `public-site/locale-switch.spec.ts`, and for the same reason.
 *
 * The property under test cannot be unit-tested: module-level label tables
 * (`PAGE_DISPLAY`, `LIST_TYPE_DISPLAY`, the dashboard's tile descriptions, the
 * sync pages' choice options) are evaluated once at import, so a table holding
 * rendered strings would leave the sidebar, the headings and the tabs in the
 * boot-time language while the surrounding page translated. Every table holds
 * message *keys* instead — and this spec is what proves it, because solid-js
 * resolves to its server build under `bun test` and no Solid reactivity can be
 * pinned there at all.
 *
 * The target language is the generated pseudo-locale: every message comes back
 * accented, padded and **bracketed**, so "did this string go through `t()`?" is
 * a bracket test rather than a translation anyone has to write.
 *
 * Selection is by CSS class throughout, never by accessible name: the names are
 * exactly what these tests change.
 */

/** Every string this spec watches, by CSS class — one per module-level table. */
function chromeTexts(page: Page) {
  return {
    // The sidebar, rendered from PAGE_DISPLAY — the table whose staleness this
    // whole spec exists to catch.
    nav: page.locator('.admin-sidebar .admin-nav-item').first(),
    // The page's own heading, which reads the same table.
    heading: page.locator('.section-heading'),
    // A dashboard tile's description, from the page's own module-level table.
    cardDesc: page.locator('.admin-card-desc').first(),
  }
}

test.describe('admin language switch', () => {
  test('relabels the sidebar, the heading and the dashboard tiles in one render', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await gotoAdminDashboard(page)

    // A marker on `window` that a reload would wipe: it is what makes the
    // assertions below evidence of a re-render rather than of a fresh boot.
    await markPage(page)

    // `toContainText` throughout: every one of these renders its message next to
    // a decorative glyph, and anchoring would fail on the glyph rather than on
    // the string under test.
    const chrome = chromeTexts(page)
    await expect(chrome.nav).toContainText('Dashboard')
    await expect(chrome.heading).toContainText('Dashboard')
    await expect(chrome.cardDesc).toContainText('Edit decks')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)

    await expectPseudo(chrome.nav, true)
    await expectPseudo(chrome.heading, true)
    await expectPseudo(chrome.cardDesc, true)

    await expectNotReloaded(page)
  })

  test('relabels an open Manage Lists form, whole phrase per list type', async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockDecksApi(page)
    await mockCollectionsApi(page)
    await gotoAdminDashboard(page, '#/lists')

    // The list-type tabs come from LIST_TYPE_DISPLAY, shared with the CLI and
    // the public site — one table, three surfaces.
    const tab = page.locator('.list-type-tab').first()
    await expect(tab).toContainText('Decks')

    // "Create New Deck" is one message per list type, not a verb glued to a
    // capitalized noun — so it survives the switch as a whole
    // sentence rather than as a half-translated splice.
    await page.locator('.btn-primary:has-text("New Deck")').click()
    const formHeading = page.locator('.section-subheading')
    await expect(formHeading).toHaveText('Create New Deck')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)

    // The form stays open across the switch: selecting an option never moves
    // focus out of the page, so this is a re-render in place.
    await expectPseudo(formHeading, true)
    await expectPseudo(tab, true)
  })

  test('relabels a streaming sync run, nested parts and all, from the keys the engine sent', async ({
    page,
  }) => {
    const [winota] = mockSyncDecks()
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockDeckSyncApi(page)
    await gotoAdminDashboard(page, '#/sync/decks')
    await markPage(page)
    await page.locator('.sync-run-btn').click()
    // The stream is open once the page says the run is under way.
    await expect(page.locator('.sync-run-btn')).toBeDisabled()

    // As the engine streams them: English `message` plus the key it came from.
    await emitStreamEvent(page, 'progress', {
      kind: 'item-start',
      item: winota!.name,
      index: 0,
      total: 1,
    })
    await emitStreamEvent(page, 'progress', {
      kind: 'log',
      level: 'info',
      item: winota!.name,
      ...syncMessage('domain.sync.changesLine', {
        summary: syncRef('domain.sync.deckCounts', {
          direction: 'pull',
          added: 1,
          removed: 0,
          quantity: 0,
        }),
      }),
    })
    await emitStreamEvent(page, 'progress', {
      kind: 'log',
      level: 'warn',
      item: null,
      ...syncMessage('domain.sync.rateLimitWait', {
        wait: syncElapsed(2000),
        retry: 1,
        maxRetries: 5,
      }),
    })
    const deckLine = page.locator('.sync-run-item .sync-run-message').first()
    const runLine = page.locator('.sync-run-note').first()
    await expect(deckLine).toHaveText('Changes: +1 added, -0 removed, ~0 quantity changed')
    await expect(runLine).toContainText('waiting 2 seconds before retry 1 of 5')

    // The run ends with its keyed summary, as the endpoint sends it.
    const summary: SyncSummary = {
      clauses: [apiMessage('admin.api.deckSync.pulled', { count: 1 })],
    }
    await emitStreamEvent(page, 'done', {
      message: renderSyncSummaryEnglish(summary),
      summary,
      report: { direction: 'pull', decks: [], failedCount: 0, unreadable: [], cancelled: false },
    })
    const banner = page.locator('.sync-run-status .alert-success')
    await expect(banner).toHaveText('Pulled 1 deck.')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)

    // Both lines re-render in the new language — the nested count clause too,
    // so no English joiner survives inside the translated sentence.
    await expectPseudo(deckLine, true)
    await expect(deckLine).not.toContainText('added')
    await expectPseudo(runLine, true)
    await expect(runLine).not.toContainText('before retry')
    // The numbers ride along as params, whatever the words around them.
    await expect(runLine).toContainText(/\b1\b.*\b5\b/)
    // And the summary banner relabels with them.
    await expectPseudo(banner, true)
    await expectNotReloaded(page)
  })

  test('relabels the unreadable-lines panel, the parser’s line kept as it was written', async ({
    page,
  }) => {
    const [winota] = mockSyncDecks()
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockDeckSyncApi(page)
    await gotoAdminDashboard(page, '#/sync/decks')
    await markPage(page)
    await page.locator('.sync-run-btn').click()
    await expect(page.locator('.sync-run-btn')).toBeDisabled()

    // As the engine streams it: each line a message, English plus its key.
    await emitStreamEvent(
      page,
      'progress',
      unreadableLinesFrame([
        {
          name: winota!.name,
          file: `${winota!.slug}.md`,
          warnings: [skippedLineWarning('4 Sol Ring (typo here')],
        },
      ]),
    )
    const line = page.locator('.sync-unreadable .sync-unreadable-line')
    await expect(line).toHaveText('Skipped malformed line: 4 Sol Ring (typo here')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(line, true)
    await expect(line).not.toContainText('Skipped malformed line')
    // The line the file holds is data, never translated.
    await expect(line).toContainText('4 Sol Ring (typo here')
    await expectNotReloaded(page)
  })

  test('relabels a finished sync’s summary, its error and a replayed reason', async ({ page }) => {
    const [winota, soldiers] = mockSyncDecks()
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockDeckSyncApi(page)
    // The non-streaming fallback's answer, carrying a keyed reason to replay.
    const summary: SyncSummary = {
      clauses: [apiMessage('admin.api.deckSync.pulled', { count: 1 })],
    }
    await fulfillJson(
      page,
      '**/api/deck-sync',
      (): DeckSyncRunResponse => ({
        success: true,
        message: renderSyncSummaryEnglish(summary),
        summary,
        report: {
          direction: 'pull',
          decks: [
            { name: winota!.name, status: 'synced', outcome: 'changed' },
            {
              name: soldiers!.name,
              status: 'skipped',
              ...reasonFields(syncMessage('domain.sync.notDeckOwner', { deckId: '222' })),
            },
          ],
          failedCount: 0,
          unreadable: [],
          cancelled: false,
        },
      }),
      { method: 'POST' },
    )
    await gotoAdminDashboard(page, '#/sync/decks')
    await page.locator('.sync-run-btn').click()
    await expect(page.locator('.sync-run-btn')).toBeDisabled()
    // The stream never connects, so the page replays the report instead.
    await emitStreamConnectionError(page)

    const banner = page.locator('.sync-run-status .alert-success')
    const reason = page
      .locator('.sync-run-item', { hasText: soldiers!.name })
      .locator('.sync-run-message')
    await expect(banner).toHaveText('Pulled 1 deck.')
    await expect(reason).toHaveText('you do not own Archidekt deck 222')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(banner, true)
    await expectPseudo(reason, true)
    await expect(reason).toContainText('222')

    // A run that fails relabels its error the same way.
    await languageSelect(page).selectOption('en')
    await page.locator('.sync-run-btn').click()
    await expect(page.locator('.sync-run-btn')).toBeDisabled()
    await emitStreamEvent(page, 'error', {
      ...apiMessage('admin.api.deckSync.loginRequired'),
      loginRequired: false,
    })
    const error = page.locator('.sync-run-status .alert-error')
    await expectPseudo(error, false)
    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(error, true)
  })

  test('relabels a finished collection sync’s list tally and CSV outcome', async ({ page }) => {
    const [blue] = MOCK_SYNC_COLLECTION_LISTS
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    const mocks = await mockCollectionSyncApi(page)
    mocks.setCsv({
      status: 'uploaded',
      cards: 40,
      rows: 37,
      uncached: 0,
      chunks: 1,
      failures: [],
      unconfirmedChunks: 0,
    })
    await gotoAdminDashboard(page, '#/sync/collection')
    await page.locator('.sync-direction .segmented-option:has-text("Push")').click()
    await page.locator('.sync-run-btn').click()
    await expect(page.locator('.sync-run-btn')).toBeDisabled()
    // The stream never connects, so the page replays the finished report.
    await emitStreamConnectionError(page)

    const meta = page.locator('.sync-run-item', { hasText: blue!.name }).locator('.sync-run-meta')
    const lead = page.locator('.sync-csv-outcome-lead')
    await expect(meta).toHaveText('+1 added, -0 removed')
    await expect(lead).toContainText('40 cards (37 rows)')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(meta, true)
    await expectPseudo(lead, true)
    // The size inside the lead is a nested message, relabelled with it.
    await expect(lead).not.toContainText('cards (37 rows)')
  })

  test('relabels an admin API result whose counts nest, and a per-list failure', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    // A partly-failed import: the summary's counts are nested messages and the
    // failed list's reason is keyed, both straight from the route's own builders.
    await mockImportChangesApi(page, [
      {
        listType: 'deck',
        slug: 'my-deck',
        name: 'My Deck',
        applied: 2,
        conflicts: [],
        droppedNotes: [],
      },
      {
        listType: 'collection',
        slug: 'binder',
        name: 'Binder',
        applied: 0,
        conflicts: [],
        droppedNotes: [],
        // What a bundle naming a list that is gone gets back: the list
        // resolver's own refusal, keyed.
        ...prefixedFields(
          'error',
          syncMessage('errors.resolveList.notFoundOfType', { type: 'collection', query: 'Binder' }),
        ),
      },
    ])
    await gotoAdminDashboard(page, '#/import/changes')
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(JSON.stringify(IMPORT_BUNDLE))
    await main.locator('button', { hasText: 'Apply 2 changes to 2 lists' }).click()

    const banner = main.locator('.alert-error')
    const failure = main.locator('.import-changes-result-error')
    await expect(banner).toHaveText('Applied 2 changes; 1 list failed')
    await expect(failure).toHaveText("No collection named 'Binder' found.")

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(banner, true)
    // The nested count relabels with the sentence around it.
    await expect(banner).not.toContainText('2 changes')
    await expectPseudo(failure, true)
    await expect(failure).toContainText('Binder')
  })

  test('relabels an Import CSV result — a row’s nested reasons, a notice — and the column labels', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    // Built by the importer's own builders: a row failing for two reasons (a
    // list of nested messages) and a notice nesting the clause it reports.
    const reason = joinSyncMessages([
      syncMessage('domain.import.csv.missingSet'),
      syncMessage('domain.import.csv.missingCollectorNumber'),
    ])
    await mockImportCsvApi(
      page,
      undefined,
      [{ lineNumber: 3, raw: 'Arcane Signet,,', ...reasonFields(reason), reason: reason.message }],
      [
        csvRowWarningMessage({
          kind: 'category-is-board',
          lineNumber: 2,
          cardName: 'Sol Ring',
          value: 'Sideboard',
          section: 'Sideboard',
        }),
      ],
    )
    await gotoAdminDashboard(page, '#/import/csv')
    await markPage(page)
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main
      .locator('textarea.form-textarea')
      .fill('Name,Set,Collector Number\nSol Ring,C19,221\nArcane Signet,,')
    await main.locator('input.form-input').fill('Red Binder')
    await main.locator('button[type="submit"]').click()

    const failure = main.locator('.csv-failures li')
    const notice = main.locator('.csv-warnings li')
    const label = main.locator('.csv-mapping-label').first()
    await expect(failure).toContainText(
      'Missing set code (required for collections); Missing collector number (required for collections)',
    )
    await expect(notice).toContainText('names a board')
    await expect(label).toContainText('Card name')
    // The column picks the page guessed from the header row.
    const picks = {
      name: main.locator('select[data-field="name"]'),
      set: main.locator('select[data-field="set"]'),
      collectorNumber: main.locator('select[data-field="collector-number"]'),
      quantity: main.locator('select[data-field="quantity"]'),
    }
    await expect(picks.name).toHaveValue('0')
    await expect(picks.set).toHaveValue('1')
    await expect(picks.collectorNumber).toHaveValue('2')
    await expect(picks.quantity).toHaveValue('-1')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(failure, true)
    // Both nested reasons relabel with the sentence around them…
    await expect(failure).not.toContainText('Missing set code')
    await expect(failure).not.toContainText('Missing collector number')
    // …the raw row stays the user's data…
    await expect(failure).toContainText('Arcane Signet,,')
    await expectPseudo(notice, true)
    await expect(notice).not.toContainText('names a board')
    await expect(notice).toContainText('Sol Ring')
    // …and the column labels come from the importer's keys, not a fixed table.
    await expectPseudo(label, true)
    await expect(label).not.toContainText('Card name')
    // The relabelled column options still show the picks the state holds: a
    // switch rewords the options, it must not reset what each select shows.
    await expectPseudo(picks.name.locator('option').first(), true)
    await expect(picks.name).toHaveValue('0')
    await expect(picks.set).toHaveValue('1')
    await expect(picks.collectorNumber).toHaveValue('2')
    await expect(picks.quantity).toHaveValue('-1')
    await expectNotReloaded(page)
  })

  test('relabels a bundle the Import Changes page refuses, the move it names included', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await gotoAdminDashboard(page, '#/import/changes')
    const main = page.locator('main')
    await main.locator('.segmented-option:has-text("Paste Text")').click()
    await main.locator('textarea.form-textarea').fill(JSON.stringify(MALFORMED_MOVE_BUNDLE))

    // Parsed in the browser: the refusal is held as the structured problem and
    // worded in the JSX.
    const alert = main.locator('.alert-error')
    await expect(alert).toHaveText(`Invalid change bundle: ${MALFORMED_MOVE_ENGLISH}`)

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(alert, true)
    await expect(alert).not.toContainText('Move #1')
    await expect(alert).not.toContainText('is not an object')
  })

  test('relabels a flat API alert held by useApiAction', async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockDecksApi(page)
    await mockCollectionsApi(page)
    await fulfillJson(
      page,
      '**/api/deck/create',
      () => ({
        success: true,
        ...apiMessage('admin.api.list.created', { listType: 'deck', name: 'Burn' }),
        slug: 'Burn',
      }),
      { method: 'POST' },
    )
    await gotoAdminDashboard(page, '#/lists')
    await page.locator('.btn-primary:has-text("New Deck")').click()
    await page.locator('input.form-input').first().fill('Burn')
    await page.locator('.btn-primary:has-text("Create Deck")').click()
    const created = page.locator('main .alert-success')
    await expect(created).toHaveText("Created deck 'Burn'")

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(created, true)
    await expect(created).toContainText('Burn')
  })

  test('relabels a list-engine refusal held by useApiAction, its list-type branch included', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockDecksApi(page)
    await mockCollectionsApi(page)
    // The lifecycle engine's collision refusal, as the create route answers it:
    // English plus its key, the list type a select branch of the message.
    await fulfillJson(
      page,
      '**/api/deck/create',
      () => ({
        success: false,
        ...syncMessage('domain.list.lifecycle.existsFolded', {
          type: 'deck',
          name: 'Burn',
          query: 'burn',
        }),
      }),
      { method: 'POST', status: 409 },
    )
    await gotoAdminDashboard(page, '#/lists')
    await page.locator('.btn-primary:has-text("New Deck")').click()
    await page.locator('input.form-input').first().fill('burn')
    await page.locator('.btn-primary:has-text("Create Deck")').click()
    const refused = page.locator('main .alert-error')
    await expect(refused).toHaveText(
      "A deck named 'Burn' already exists (it matches 'burn' under list-name folding).",
    )

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(refused, true)
    // The names ride through untranslated inside the relabelled sentence.
    await expect(refused).toContainText('Burn')
    await expect(refused).toContainText('burn')
  })

  test('relabels a Settings save the config validator refused, the nested field refusal included', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockConfigApi(page)
    await mockTotpApi(page)
    await mockStatusApi(page)
    // The refusal exactly as `PUT /api/config` sends it: English plus the key,
    // the field's own refusal nested inside its section's.
    const reason = syncRef('domain.config.mustBeEither', {
      field: 'ciSystem',
      first: 'github-actions',
      second: 'manual',
    })
    await fulfillJson(
      page,
      '**/api/config',
      () => ({
        success: false,
        ...syncMessage('domain.config.inSection', { section: 'site', reason }),
      }),
      { method: 'PUT', status: 400 },
    )
    await gotoAdminDashboard(page)
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Settings")').click()
    await page.locator('main button:has-text("Save")').click()
    const refused = page.locator('main .alert-error')
    await expect(refused).toHaveText('site config: "ciSystem" must be "github-actions" or "manual"')
    await markPage(page)

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(refused, true)
    // The nested refusal relabels with its frame, its key names and values kept.
    const nested = pseudoCatalog()['domain.config.mustBeEither']
    if (typeof nested !== 'string') throw new Error('domain.config.mustBeEither is not a string')
    await expect(refused).toContainText(
      nested
        .replace('{field}', 'ciSystem')
        .replace('{first}', 'github-actions')
        .replace('{second}', 'manual'),
    )
    await expect(refused).not.toContainText('" must be "')
    await expectNotReloaded(page)
  })

  test('relabels a refused Default Categories draft, the category rule nested', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockConfigApi(page)
    await mockTotpApi(page)
    await mockStatusApi(page)
    await gotoAdminDashboard(page)
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Settings")').click()
    // Validated as it is typed, in the browser: the refusal is the category
    // rule's own message, held unrendered and rendered in the JSX.
    await page.locator('input[name="defaultCategories"]').fill('Ramp, Tokens\u0001Extras')
    const refused = page.locator('main .form-error')
    await expect(refused).toHaveText(
      'Invalid category "Tokens\\u0001Extras": a category is non-empty plain text that cannot contain a comma or a control character.',
    )
    await markPage(page)

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(refused, true)
    // The nested shape rule relabels with its sentence; the value is the owner's.
    const rule = pseudoCatalog()['domain.card.category.shapeRule']
    if (typeof rule !== 'string') throw new Error('domain.card.category.shapeRule is not a string')
    await expect(refused).toContainText(rule)
    await expect(refused).toContainText('"Tokens\\u0001Extras"')
    await expectNotReloaded(page)
  })

  test('relabels a cache refresh’s failure, its nested duration and holder included', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockCacheRefreshApi(page)
    await gotoAdminDashboard(page, '#/cache')
    await page.locator('main button:has-text("Refresh Cache")').click()
    // A lock time-out exactly as the route sends it: English plus the key, its
    // timeout a duration and its holder a message of their own.
    await emitStreamEvent(
      page,
      'error',
      syncMessage('domain.cache.lockTimedOut', {
        timeout: syncDuration(30_000),
        holder: syncRef('domain.cache.lockHolder', {
          operation: 'bulk card cache download',
          pid: 4242,
          hostname: 'build-box',
        }),
      }),
    )
    const error = page.locator('main .alert-error')
    await expect(error).toHaveText(
      'Timed out after less than a minute waiting for the cache lock held by "bulk card cache download" (pid 4242 on build-box). If no other ritual process is running, delete the lock file manually.',
    )

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(error, true)
    // The holder and the duration are nested messages: each relabelled with the
    // sentence, the holder's data kept.
    await expect(error).not.toContainText('(pid 4242 on build-box)')
    await expect(error).not.toContainText('less than a minute')
    await expect(error).toContainText('bulk card cache download')
    await expect(error).toContainText('4242')

    // A finished refresh's notice relabels the same way.
    await languageSelect(page).selectOption('en')
    await page.locator('main button:has-text("Refresh Cache")').click()
    await emitStreamEvent(page, 'done', apiMessage('admin.api.cache.refreshed'))
    const done = page.locator('main .alert-success')
    await expect(done).toHaveText('Cache refreshed successfully')
    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(done, true)
  })

  test('relabels the buylist refresh’s outcome and the failure it fell back on', async ({
    page,
  }) => {
    // The refresh's warning is the engine's message — English plus its key —
    // held unrendered beside the card's own outcome line, so both relabel.
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockBuylistApi(page, {
      refresh: {
        refreshed: false,
        staleFallback: syncMessage('domain.cache.cardKingdom.downloadHttpFailed', { status: 503 }),
        skippedRows: [
          syncMessage('domain.cache.cardKingdom.feed.productSkipped', {
            index: 3,
            reason: syncRef('domain.cache.cardKingdom.product.noName'),
          }),
        ],
      },
    })
    await gotoAdminDashboard(page, '#/cache')
    const card = page.locator('.cache-card')
    await card.locator('button:has-text("Refresh buylist")').click()
    const warning = card.locator('.cache-card-warnings:not(.cache-card-skipped) li')
    const skipped = card.locator('.cache-card-skipped li')
    const outcome = card.locator('.cache-card-status')
    await expect(warning).toHaveText('Card Kingdom feed download failed: HTTP 503')
    await expect(skipped).toHaveText('Skipped Card Kingdom product data[3]: missing card name')
    await expect(outcome).toHaveText('The buylist was not updated.')
    await markPage(page)

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(warning, true)
    await expect(warning).toContainText('503')
    // The row's reason nests, so it relabels with the line around it.
    await expectPseudo(skipped, true)
    await expect(skipped).not.toContainText('missing card name')
    await expectPseudo(outcome, true)
    await expectNotReloaded(page)
  })

  test('relabels a buylist refresh that failed outright', async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockBuylistApi(page, {
      refreshFailure: syncMessage('domain.cache.cardKingdom.downloadHttpFailed', { status: 503 }),
    })
    await gotoAdminDashboard(page, '#/cache')
    const card = page.locator('.cache-card')
    await card.locator('button:has-text("Refresh buylist")').click()
    // The route's refusal is the card's outcome line, held as the message.
    const outcome = card.locator('.cache-card-status')
    await expect(outcome).toHaveText('Card Kingdom feed download failed: HTTP 503')
    await expect(card.locator('.cache-card-warnings')).toHaveCount(0)
    await markPage(page)

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(outcome, true)
    await expect(outcome).toContainText('503')
    await expectNotReloaded(page)
  })

  test('relabels a running cache refresh’s progress line, its sizes included', async ({ page }) => {
    // German with no dictionary: the sentence stays English, but the sizes are
    // nested params `Intl` renders, so they take the German decimal mark.
    await offerLocales(page, ['en', PSEUDO_LOCALE, 'de'])
    await fulfillJson(page, '**/locales/de.json', {})
    await mockCacheRefreshApi(page)
    await gotoAdminDashboard(page, '#/cache')
    await page.locator('main button:has-text("Refresh Cache")').click()
    await emitStreamEvent(page, 'progress', cacheRefreshDownloadFrame())
    const line = page.locator('main .progress-message')
    await expect(line).toHaveText('Processing: 50% (36.25/72.50 MiB)')
    await markPage(page)

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(line, true)
    await expect(line).not.toContainText('Processing:')

    await languageSelect(page).selectOption('de')
    await expect(line).toHaveText('Processing: 50% (36,25/72,50 MiB)')
    // A re-render of the line already on screen, not a fresh page.
    await expectNotReloaded(page)
  })

  test('relabels the Move Cards commit banner, held as the commit’s outcome', async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockMoveCardsApi(page)
    await gotoAdminDashboard(page, '#/move')
    await expect(page.locator('.section-heading')).toContainText('Move Cards')
    await page.locator('#move-list-select').selectOption('collection:move-binder')
    await expect(page.locator('.edit-btn-move')).toHaveCount(1)
    await page.locator('.edit-btn-move').first().click()
    await page
      .locator('.move-destination-menu .card-context-menu-item', { hasText: 'Move Deck' })
      .click()
    await expect(page.locator('.changes-badge')).toHaveText('1')
    await page.locator('.btn-save').click()
    const banner = page.locator('main .alert-success')
    await expect(banner).toHaveText('Moved 1 card.')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(banner, true)
  })

  test('labels a stored audit reason from the catalog, and shows an unknown one as stored', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await mockAuditLogApi(page)
    await gotoAdminDashboard(page, '#/audit')
    const reasons = page.locator('td.audit-responsive-md')
    await expect(reasons.first()).toHaveText('Login successful')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(reasons.first(), true)
    // A reason this version does not know is a stored identifier it cannot label.
    await expect(reasons.nth(1)).toHaveText('Invalid password')
  })

  test('relabels a deck editor’s label badge and board heading, the deck’s own names kept', async ({
    page,
  }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await gotoAdminDashboard(page)
    const ring = makeMockScryfallCard({ id: 'vocab-ring', name: 'Sol Ring' })
    const bolt = makeMockScryfallCard({ id: 'vocab-bolt', name: 'Lightning Bolt' })
    await fulfillJson(
      page,
      '**/api/decks',
      { decks: [{ slug: 'vocab-deck', name: 'Vocab Deck' }] },
      { method: 'GET' },
    )
    await fulfillJson(page, '**/api/deck/vocab-deck', {
      success: true,
      slug: 'vocab-deck',
      contentHash: 'hash-1',
      deck: {
        name: 'Vocab Deck',
        sections: [
          {
            name: 'Main',
            cards: [{ quantity: 1, name: 'Sol Ring', cardId: 1, labels: ['proxy'] }],
          },
          { name: 'Sideboard', cards: [{ quantity: 1, name: 'Lightning Bolt', cardId: 2 }] },
        ],
      },
      cards: { 'Sol Ring': ring, 'Lightning Bolt': bolt },
      printings: {},
      lowestPriceCards: {},
      lowestPriceCardsEur: {},
      lowestPriceCardsTix: {},
      symbolMap: {},
      frontMatter: {},
    })
    await openListEditor(page, 'deck')
    await selectList(page, 'deck', 'vocab-deck')
    await page.locator('.card-item').first().waitFor({ state: 'visible', timeout: 15_000 })
    await markPage(page)

    const badge = page.locator('.card-item[data-name="sol ring"] .card-label-badge.label-proxy')
    const boardHeading = page.locator('[data-section="board:Sideboard"] .section-divider h2')
    await expect(badge).toHaveText('proxy')
    await expect(boardHeading).toContainText('Sideboard')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)

    await expect(badge).toHaveText(pseudoString('domain.label.badge.proxy'))
    await expect(boardHeading).toContainText(pseudoString('domain.board.sideboard'))
    await expect(boardHeading).not.toContainText('Sideboard')
    await expectNotReloaded(page)
  })

  test('stamps the document language and remembers the choice', async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await gotoAdminDashboard(page)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)

    await expect(page.locator('html')).toHaveAttribute('lang', PSEUDO_LOCALE)
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
    await expect.poll(() => storedLocale(page)).toBe(PSEUDO_LOCALE)
  })

  test('survives navigation within the SPA', async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await gotoAdminDashboard(page)
    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    await expectPseudo(chromeTexts(page).nav, true)

    // `page.evaluate` on the hash, never `page.goto`: goto reloads the document
    // and would re-boot the app, which proves nothing about the running one.
    await page.evaluate(() => {
      window.location.hash = '#/build'
    })

    await expectPseudo(page.locator('.section-heading'), true)
    await expectPseudo(page.locator('.page-desc'), true)
  })

  test('the __ritualLocale__ seam relabels chrome painted before its dictionary arrived', async ({
    page,
  }) => {
    // The seam names the locale at once, so the sidebar first renders for
    // `en-XA` from the English fallback; the dictionary is held back until it
    // is on screen, then has to re-render it without the tag changing.
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await setLocale(page, PSEUDO_LOCALE)
    const release = await holdPseudoDictionary(page)
    await gotoAdminDashboard(page)

    const chrome = chromeTexts(page)
    await expect(chrome.nav).toContainText('Dashboard')
    await expect(chrome.heading).toContainText('Dashboard')
    await expect(chrome.cardDesc).toContainText('Edit decks')
    await expect(page.locator('html')).toHaveAttribute('lang', PSEUDO_LOCALE)
    // Evidence the relabel below is a re-render of this page, not a reload.
    await markPage(page)

    release()

    await expectPseudo(chrome.nav, true)
    await expectPseudo(chrome.heading, true)
    await expectPseudo(chrome.cardDesc, true)
    await expectNotReloaded(page)
  })

  test('hides itself when this build ships a single locale', async ({ page }) => {
    await offerLocales(page, ['en'])
    await gotoAdminDashboard(page)

    await expect(languageSelect(page)).toHaveCount(0)
    await expectPseudo(chromeTexts(page).nav, false)
  })
})

test.describe('admin language switch — a dictionary that cannot be loaded', () => {
  test('the picker goes back to English with the page', async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    await failPseudoDictionary(page)
    await gotoAdminDashboard(page)

    await languageSelect(page).selectOption(PSEUDO_LOCALE)

    await expect.poll(() => storedLocale(page)).toBe('en')
    await expect(languageSelect(page)).toHaveValue('en')
    await expect(chromeTexts(page).nav).toContainText('Dashboard')
  })
})

test.describe('admin language switch — the configured interface language', () => {
  // A browser asking for no language this build ships, so the configured
  // `uiLocale` is the tier that decides.
  test.use({ locale: 'fr-FR' })

  test.beforeEach(async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
  })

  test('applies once the config has been read', async ({ page }) => {
    await serveConfigApi(page, { uiLocale: PSEUDO_LOCALE })
    await gotoAdminDashboard(page)

    await expectPseudo(chromeTexts(page).nav, true)
    await expect(page.locator('html')).toHaveAttribute('lang', PSEUDO_LOCALE)
    await expect(languageSelect(page)).toHaveValue(PSEUDO_LOCALE)
    // The configured default is not a choice: nothing is stored for it.
    expect(await storedLocale(page)).toBeNull()
  })

  test('saving another interface language in Settings relabels the app', async ({ page }) => {
    await serveConfigApi(page)
    await gotoAdminDashboard(page)
    await openAdminPage(page, 'Settings')
    await markPage(page)
    const nav = chromeTexts(page).nav
    await expect(nav).toContainText('Dashboard')

    const main = page.locator('main')
    await main.locator('select[name="uiLocale"]').selectOption(PSEUDO_LOCALE)
    await main.locator('button.btn-primary', { hasText: /^Sav/ }).click()

    await expectPseudo(nav, true)
    await expect(main.locator('.alert-success')).toBeVisible()
    await expectNotReloaded(page)
  })

  test('a uiLocale changed on the server is picked up by the next navigation', async ({ page }) => {
    const served = await serveConfigApi(page)
    await gotoAdminDashboard(page)
    await markPage(page)
    const nav = chromeTexts(page).nav
    await expect(nav).toContainText('Dashboard')

    served.set({ uiLocale: PSEUDO_LOCALE })
    const before = served.reads()
    await page.evaluate(() => {
      window.location.hash = '#/build'
    })

    await expectPseudo(nav, true)
    // The navigation's own read of the config brought it.
    expect(served.reads()).toBeGreaterThan(before)
    expect(await storedLocale(page)).toBeNull()
    await expectNotReloaded(page)
  })

  test('a pick is not overruled by a uiLocale that changes on the server afterwards', async ({
    page,
  }) => {
    const other = localeTag('de')
    await offerLocales(page, ['en', PSEUDO_LOCALE, other])
    // An empty dictionary: were the configured language to win, the page
    // would fall back to English.
    await fulfillJson(page, `**/locales/${other}.json`, {})
    const served = await serveConfigApi(page)
    await gotoAdminDashboard(page)

    await languageSelect(page).selectOption(PSEUDO_LOCALE)
    const nav = chromeTexts(page).nav
    await expectPseudo(nav, true)

    served.set({ uiLocale: other })
    const before = served.reads()
    await page.evaluate(() => {
      window.location.hash = '#/build'
    })
    await expect.poll(() => served.reads()).toBeGreaterThan(before)
    await expectPseudo(page.locator('.section-heading'), true)

    await expectPseudo(nav, true)
    await expect(languageSelect(page)).toHaveValue(PSEUDO_LOCALE)
    expect(await storedLocale(page)).toBe(PSEUDO_LOCALE)
  })
})
