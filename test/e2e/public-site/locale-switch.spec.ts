import { test, expect } from '../helpers/test'
import type { Page } from '@playwright/test'
import { LOCALE_STORAGE_KEY } from '../../../src/i18n/runtime'
import { fulfillJson } from '../helpers/fulfill'
import { holdRoute } from '../helpers/hold'
import { settleLayout } from '../helpers/header'
import { filterRow, openFilterMenu } from '../helpers/filter-menu'
import {
  expectNotReloaded,
  expectPseudo,
  failPseudoDictionary,
  holdPseudoDictionary,
  languageSelect,
  markPage,
  pseudoCatalog,
  pseudoString,
  PSEUDO_LOCALE,
  PSEUDO_TEXT,
  pickLanguage,
  rememberLocale,
  revealLanguageSelect,
  setLocale,
  storedLocale,
} from '../helpers/i18n'
import { localeTag } from '../../../src/i18n/locale-tag-message'
import { MALFORMED_MOVE_BUNDLE, MALFORMED_MOVE_ENGLISH } from '../../helpers/change-problem'
import type { LocaleCatalog, LocaleTag } from '../../../src/i18n/types'
import {
  makeCollectionSummary,
  makeDeckDetail,
  makeDeckSummary,
  makeSiteIndex,
  mockPublicSiteCollectionWithTags,
  mockPublicSiteCombinedLists,
  mockPublicSiteDeckForFilters,
  mockPublicSiteDeckWithDoubleFacedCard,
  mockPublicSiteForTrade,
} from '../helpers/mock-public-site'
import { enterEditMode, openEditTags } from '../helpers/list-ui'
import { makeMockScryfallCard } from '../helpers/mock-cards'
import { expectSameNode, markNode } from '../helpers/node-identity'

/**
 * Switching the UI language at runtime.
 *
 * The property under test is the one that cannot be unit-tested: module-level
 * label tables (`NAV_DESTINATIONS`, the toolbar's view-mode titles, the filter
 * menu's match-mode copy, the index sort options) are evaluated once at import,
 * so a table holding rendered strings would leave the chrome in the boot-time
 * language while the surrounding page translated. Every table holds message
 * *keys* instead — and this spec is what proves it, because solid-js resolves
 * to its server build under `bun test` and no Solid reactivity can be pinned
 * there at all.
 *
 * The target language is the generated pseudo-locale: every message comes back
 * accented, padded and **bracketed**, so "did this string go through `t()`?"
 * is a bracket test rather than a translation anyone has to write. Text
 * still rendering as plain ASCII after the switch is a hardcoded literal.
 *
 * Selection is by CSS class throughout, never by accessible name: the names are
 * exactly what these tests change.
 */

const DECK_SLUG = 'test-filter-deck'
const DECK_HASH = `#/deck/${DECK_SLUG}`

/**
 * The filter deck, on a site that publishes both English and the pseudo-locale.
 *
 * Registered after `mockPublicSiteDeckForFilters` so it wins: Playwright matches
 * route handlers in reverse registration order, so this index replaces that
 * helper's English-only one while its deck payload still answers.
 */
async function mockBilingualSite(
  page: Page,
  available: LocaleTag[] = [localeTag('en'), PSEUDO_LOCALE],
) {
  await mockPublicSiteDeckForFilters(page)
  await fulfillJson(
    page,
    '**/index.json',
    makeSiteIndex({
      decks: [makeDeckSummary({ slug: DECK_SLUG, name: 'Test Filter Deck', cardCount: 6 })],
      priceSources: ['tcgplayer', 'cardmarket'],
      availableLocales: available,
    }),
  )
  await fulfillJson(page, `**/locales/${PSEUDO_LOCALE}.json`, pseudoCatalog())
}

/** Every string this spec watches, by CSS class — one per chrome surface. */
function chromeTexts(page: Page) {
  return {
    // The header nav, rendered from the shared NAV_DESTINATIONS table — the
    // table whose staleness this whole spec exists to catch. (The phone tab bar
    // renders the same list and mounts only at phone widths.)
    nav: page.locator('.site-nav-link').first(),
    // "Group:" — the toolbar's own label, beside the grouping dropdown.
    toolbarLabel: page.locator('.toolbar-label').first(),
    // The Filters toolbar chip.
    filterChip: page.locator('.filter-menu > button'),
    // The footer's Scryfall credit link: the brand name is a catalog entry too.
    scryfallLink: page.locator('footer.site-footer a[href="https://scryfall.com"]'),
    // A tile's copy-count badge (the fixture's one two-copy card).
    qtyBadge: page.locator('.card-item[data-name="golgari lord"] .qty-badge'),
  }
}

/** A third language for the specs that need two to race; its dictionary relabels the first nav link only. */
const SECOND_LOCALE: LocaleTag = localeTag('de')
const SECOND_NAV = 'Stapel'
const SECOND_CATALOG = { 'domain.nav.decks': SECOND_NAV } satisfies LocaleCatalog

/** The `window` property the document-stamp test fills with every `lang` the document is given. */
type LangStamps = { __langStamps__?: string[] }

/** The `window` property {@link recordLocaleWrites} fills. */
type LocaleWrites = { __localeWrites__?: string[] }

/**
 * Record every value the page writes under the remembered-locale key, in
 * order, from the first document load on. Call it before the page navigates;
 * the returned function reads the record.
 */
async function recordLocaleWrites(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript((key) => {
    const writes: string[] = []
    ;(window as unknown as LocaleWrites).__localeWrites__ = writes
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (name: string, value: string): void {
      if (name === key) writes.push(value)
      setItem.call(this, name, value)
    }
  }, LOCALE_STORAGE_KEY)
  return () => page.evaluate(() => (window as unknown as LocaleWrites).__localeWrites__ ?? [])
}

test.describe('public site language switch', () => {
  test.beforeEach(async ({ page }) => {
    await mockBilingualSite(page)
  })

  test('relabels the nav, the toolbar and an open filter panel in one render', async ({ page }) => {
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await revealLanguageSelect(page)

    // A marker on `window` that a reload would wipe: it is what makes the
    // assertions below evidence of a re-render rather than of a fresh boot.
    await markPage(page)

    const chrome = chromeTexts(page)
    await expect(chrome.nav).toHaveText('Decks')
    await expect(chrome.toolbarLabel).toHaveText('Group:')
    await expect(chrome.filterChip).toContainText('Filters')
    await expect(chrome.scryfallLink).toHaveText('Scryfall')
    await expect(chrome.qtyBadge).toHaveText('2x')

    // The filter panel stays open across the switch — `selectOption` sets the
    // value without a mouse press, so the panel's outside-mousedown dismissal
    // never fires. That is the point: a panel already on screen has to
    // re-render in place, not on its next open.
    const panel = await openFilterMenu(page)
    const panelLabel = panel.locator('.filter-label').first()
    const matchModeButton = panel.locator('.filter-toggle-group button').first()
    await expect(panelLabel).toHaveText('Name')

    await languageSelect(page).selectOption(PSEUDO_LOCALE)

    await expect(panel).toBeVisible()
    await expectPseudo(chrome.nav, true)
    await expectPseudo(chrome.toolbarLabel, true)
    await expectPseudo(chrome.filterChip, true)
    await expectPseudo(chrome.scryfallLink, true)
    // Too short to carry the pseudo-locale's brackets (its length cap), so the
    // badge is pinned to the pseudo template itself — the count is the data the
    // translator places, not prose.
    const badge = pseudoCatalog()['site.card.quantityBadge']
    if (typeof badge !== 'string') throw new Error('site.card.quantityBadge is not a string')
    await expect(chrome.qtyBadge).toHaveText(badge.replace('{count}', '2'))
    await expect(chrome.qtyBadge).not.toHaveText('2x')
    await expectPseudo(panelLabel, true)
    await expectPseudo(matchModeButton, true)

    await expectNotReloaded(page)
  })

  test('relabels a numeric filter’s refusal in place, keeping the rejected draft', async ({
    page,
  }) => {
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await revealLanguageSelect(page)
    const panel = await openFilterMenu(page)
    const field = panel.locator('#filter-mana-value')
    const error = filterRow(page, 'filter-mana-value').locator('.filter-error')
    // Parsed on the debounced commit; the rejection is held as a message key
    // and worded in the row's JSX.
    await field.fill('-1')
    await expect(error).toHaveText('Mana value must be a non-negative integer')
    await markPage(page)

    await pickLanguage(page, PSEUDO_LOCALE)

    await expect(panel).toBeVisible()
    await expectPseudo(error, true)
    await expect(error).not.toContainText('Mana value must be')
    // The draft the visitor typed is theirs; the switch only relabels.
    await expect(field).toHaveValue('-1')
    // A rejected draft never reached the filters, before or after the switch.
    await expect(page.locator('.filter-menu-badge')).toHaveCount(0)
    await expectNotReloaded(page)
  })

  test('relabels group headings in place, keeping every group and the grouping', async ({
    page,
  }) => {
    await page.goto(`${DECK_HASH}?group=color-identity`)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await markPage(page)

    // The grouper's sections (the Maybeboard renders apart, as its board).
    const sections = page.locator('[data-section^="color:"]')
    const headings = sections.locator('.section-divider h2')
    const keys = () => sections.evaluateAll((els) => els.map((el) => el.dataset.section))
    const counts = () =>
      sections.evaluateAll((els) => els.map((el) => el.querySelectorAll('.card-item').length))
    const anchor = sections.first().locator('.section-divider')
    const order = ['color:C', 'color:W', 'color:G', 'color:BG']
    await expect(headings).toHaveText(['Colorless', 'White', 'Green', 'Golgari (BG)'])
    expect(await keys()).toEqual(order)
    // The heading anchor is built from the key, never from the heading.
    await expect(anchor).toHaveAttribute('id', 'section-color_3a_C')
    const countsBefore = await counts()

    await pickLanguage(page, PSEUDO_LOCALE)

    for (const heading of await headings.all()) await expectPseudo(heading, true)
    // The mana letters are data the translator places, not prose.
    await expect(headings.last()).toContainText('BG')
    // A group's identity is its code, not its heading: same groups, same order.
    expect(await keys()).toEqual(order)
    expect(await counts()).toEqual(countsBefore)
    await expect(anchor).toHaveAttribute('id', 'section-color_3a_C')
    // The grouping itself is untouched: the dropdown and the shared link.
    await expect(page.locator('.toolbar-select').first()).toHaveValue('color-identity')
    await expect(page).toHaveURL(/group=color-identity/)
    await expectNotReloaded(page)
  })

  test('relabels a change bundle’s refusal in the Load Changes dialog, the move it names included', async ({
    page,
  }) => {
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await revealLanguageSelect(page)
    await page.locator('.btn-edit').click()
    await page.locator('.edit-banner').getByRole('button', { name: 'Load Changes' }).click()
    const dialog = page.locator('.import-dialog')
    // The bundle is validated in the browser; its refusal is a structured
    // problem the dialog holds unrendered and words in the JSX.
    await dialog.locator('.import-dialog-textarea').fill(JSON.stringify(MALFORMED_MOVE_BUNDLE))
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    const error = dialog.locator('.form-error')
    await expect(error).toHaveText(MALFORMED_MOVE_ENGLISH)

    await pickLanguage(page, PSEUDO_LOCALE)
    await expectPseudo(error, true)
    // The record it is about relabels with the sentence around it.
    await expect(error).not.toContainText('Move #1')
    await expect(error).not.toContainText('is not an object')
  })

  test('relabels a refused theme file in the theme editor', async ({ page }) => {
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await revealLanguageSelect(page)
    await page.getByRole('button', { name: 'Theme', exact: true }).click()
    await page.getByRole('button', { name: /Customize theme/ }).click()
    // A variable that is not a CSS custom property: the parser's refusal is a
    // message the editor holds unrendered and words in the JSX.
    await page.locator('.theme-editor input[type="file"]').setInputFiles({
      name: 'bad.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ name: 'mine', variables: { accent: 'red' } })),
    })
    const error = page.locator('.theme-editor-error')
    await expect(error).toHaveText("Variable name 'accent' must start with '--'")

    await markPage(page)
    await pickLanguage(page, PSEUDO_LOCALE)
    await expectPseudo(error, true)
    await expect(error).toContainText('accent')
    await expect(error).not.toContainText('must start with')
    await expectNotReloaded(page)
  })

  test('relabels a label badge and a standard board heading, keeping the section’s identity', async ({
    page,
  }) => {
    const bolt = makeMockScryfallCard({ id: 'vocab-bolt', name: 'Vocab Bolt' })
    const ring = makeMockScryfallCard({ id: 'vocab-ring', name: 'Vocab Ring' })
    const token = makeMockScryfallCard({ id: 'vocab-token', name: 'Vocab Token' })
    await fulfillJson(
      page,
      '**/decks/vocab-deck.json',
      makeDeckDetail({
        deck: {
          name: 'Vocab Deck',
          sections: [
            {
              name: 'Main',
              cards: [
                { quantity: 1, name: bolt.name, cardId: 1, labels: ['proxy'] },
                { quantity: 1, name: 'Filler', cardId: 2 },
              ],
            },
            { name: 'Sideboard', cards: [{ quantity: 1, name: ring.name, cardId: 3 }] },
            { name: 'Tokens', cards: [{ quantity: 1, name: token.name, cardId: 4 }] },
          ],
        },
        cards: {
          [bolt.name]: bolt,
          [ring.name]: ring,
          [token.name]: token,
          Filler: makeMockScryfallCard({ name: 'Filler' }),
        },
      }),
    )
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        decks: [makeDeckSummary({ slug: 'vocab-deck', name: 'Vocab Deck', cardCount: 3 })],
        availableLocales: [localeTag('en'), PSEUDO_LOCALE],
      }),
    )
    await page.goto('#/deck/vocab-deck')
    await page.waitForSelector('.card-item', { timeout: 15_000 })
    await markPage(page)

    const badge = page.locator('.card-item[data-name="vocab bolt"] .card-label-badge.label-proxy')
    const board = page.locator('[data-section="board:Sideboard"]')
    const boardHeading = board.locator('.section-divider h2')
    // A section that is not a standard board is the owner's own heading.
    const ownHeading = page.locator('[data-section="board:Tokens"] .section-divider h2')
    await expect(badge).toHaveText('proxy')
    await expect(boardHeading).toContainText('Sideboard')
    await expect(ownHeading).toContainText('Tokens')

    await pickLanguage(page, PSEUDO_LOCALE)

    // Both are pinned to the pseudo template itself: the badge is too short to
    // carry the pseudo-locale's brackets (its length cap).
    await expect(badge).toHaveText(pseudoString('domain.label.badge.proxy'))
    await expect(boardHeading).toContainText(pseudoString('domain.board.sideboard'))
    await expect(boardHeading).not.toContainText('Sideboard')
    await expect(ownHeading).toContainText('Tokens')
    // The board's identity is the deck's own section name, not its heading.
    await expect(board).toHaveCount(1)
    await expect(board.locator('.card-item')).toHaveCount(1)
    await expectNotReloaded(page)
  })

  test('relabels a theme file that is not JSON, the engine’s own wording never shown', async ({
    page,
    browserName,
  }) => {
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await revealLanguageSelect(page)
    await page.getByRole('button', { name: 'Theme', exact: true }).click()
    await page.getByRole('button', { name: /Customize theme/ }).click()
    await page.locator('.theme-editor input[type="file"]').setInputFiles({
      name: 'bad.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{ not json'),
    })
    const error = page.locator('.theme-editor-error')
    // V8 names where the file stops being JSON; other engines may not.
    await expect(error).toHaveText(
      browserName === 'chromium'
        ? 'This file is not valid JSON (line 1, column 3).'
        : /^This file is not valid JSON( \(line 1, column \d+\))?\.$/,
    )

    await markPage(page)
    await pickLanguage(page, PSEUDO_LOCALE)
    await expectPseudo(error, true)
    await expect(error).not.toContainText('not valid JSON')
    await expectNotReloaded(page)
  })

  test('the combined view’s source line survives a language switch', async ({ page }) => {
    await mockPublicSiteCombinedLists(page)
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        decks: [makeDeckSummary({ slug: 'cv-deck', name: 'CV Deck', cardCount: 3 })],
        collections: [makeCollectionSummary({ slug: 'cv-box', name: 'CV Box', cardCount: 1 })],
        availableLocales: [localeTag('en'), PSEUDO_LOCALE],
      }),
    )
    await page.goto('#/combined?lists=deck:cv-deck,collection:cv-box')
    const sources = page.locator('.combined-sources')
    const firstLink = page.locator('.combined-source-name').first()
    await expect(page.locator('.combined-source-name')).toHaveText(['CV Deck', 'CV Box'], {
      timeout: 15_000,
    })
    await markNode(firstLink)
    await markPage(page)

    await pickLanguage(page, PSEUDO_LOCALE)

    await expectPseudo(sources, true)
    // The line's pieces are the same lists in the same order: the switch
    // relabels the sentence around them and keeps their links.
    await expect(page.locator('.combined-source-name')).toHaveText(['CV Deck', 'CV Box'])
    await expectSameNode(firstLink)
    await expectNotReloaded(page)
  })

  test('stamps the document language and remembers the choice', async ({ page }) => {
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')

    await pickLanguage(page, PSEUDO_LOCALE)

    await expect(page.locator('html')).toHaveAttribute('lang', PSEUDO_LOCALE)
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
    await expect.poll(() => storedLocale(page)).toBe(PSEUDO_LOCALE)
  })

  test('survives navigation within the SPA', async ({ page }) => {
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await pickLanguage(page, PSEUDO_LOCALE)
    await expectPseudo(chromeTexts(page).toolbarLabel, true)

    // `page.evaluate` on the hash, never `page.goto`: goto reloads the document
    // and would re-boot the app, which proves nothing about the running one.
    await page.evaluate(() => {
      window.location.hash = '#/collections'
    })

    // The index tabs render their own headings and toolbar from separate label
    // tables, so this also covers the index sort/group dropdowns.
    await expectPseudo(page.locator('.section-title'), true)
    await expectPseudo(page.locator('.site-nav-link').first(), true)
  })

  test('a remembered locale whose dictionary cannot be fetched boots in English', async ({
    page,
  }) => {
    await rememberLocale(page, PSEUDO_LOCALE)
    await failPseudoDictionary(page)

    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await expect(chromeTexts(page).nav).toHaveText('Decks')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  })

  test('a remembered locale keeps the shell’s document stamp while its dictionary loads', async ({
    page,
  }) => {
    await rememberLocale(page, PSEUDO_LOCALE)
    const held = await holdRoute(page, `**/locales/${PSEUDO_LOCALE}.json`)
    // Every `lang` the document is given from the first paint on, so a stamp
    // that is overwritten again before an assertion runs is still seen.
    await page.addInitScript(() => {
      const seen: string[] = []
      ;(window as unknown as LangStamps).__langStamps__ = seen
      new MutationObserver(() => seen.push(document.documentElement.lang)).observe(document, {
        attributes: true,
        attributeFilter: ['lang'],
        subtree: true,
      })
    })

    await page.goto(DECK_HASH)
    await held.arrived
    // The boot rendering (no config, no dictionary) is not stamped: the
    // shell's stamp of the remembered locale stands.
    await expect(page.locator('html')).toHaveAttribute('lang', PSEUDO_LOCALE)

    held.release()
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await expectPseudo(chromeTexts(page).nav, true)
    const stamps = await page.evaluate(() => (window as unknown as LangStamps).__langStamps__)
    expect(stamps).not.toContain('en')
    await expect(page.locator('html')).toHaveAttribute('lang', PSEUDO_LOCALE)
  })

  test('?locale= in the hash query outranks the remembered choice', async ({ page }) => {
    await rememberLocale(page, 'en')

    await page.goto(`${DECK_HASH}?locale=${PSEUDO_LOCALE}`)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await revealLanguageSelect(page)

    await expectPseudo(chromeTexts(page).toolbarLabel, true)
    await expect(languageSelect(page)).toHaveValue(PSEUDO_LOCALE)
  })

  test('the __ritualLocale__ seam holds the app until its dictionary arrives, then boots it translated', async ({
    page,
  }) => {
    // The seam names the locale at once; the boot gate waits for its
    // dictionary, so only the boot frame is on screen while it is held.
    await setLocale(page, PSEUDO_LOCALE)
    const release = await holdPseudoDictionary(page)
    await page.goto(DECK_HASH)

    const chrome = chromeTexts(page)
    await expect(chrome.nav).toHaveText('Decks')
    await expect(page.locator('html')).toHaveAttribute('lang', PSEUDO_LOCALE)
    await expect(page.locator('[data-view]')).toHaveCount(0)
    await expect(page.locator('.quick-switch-trigger')).toHaveCount(0)
    // Evidence the app below boots into this page, not a reload.
    await markPage(page)

    release()

    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await expectPseudo(chrome.nav, true)
    await expectPseudo(chrome.toolbarLabel, true)
    await expectPseudo(chrome.scryfallLink, true)
    await expectNotReloaded(page)
  })

  test('a dictionary that cannot be loaded leaves the page, the picker and the stored choice in English', async ({
    page,
  }) => {
    await failPseudoDictionary(page)
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    await pickLanguage(page, PSEUDO_LOCALE)

    await expect.poll(() => storedLocale(page)).toBe('en')
    // The picker follows the page back to English: it does not keep naming
    // the language that failed.
    await expect(languageSelect(page)).toHaveValue('en')
    await expect(chromeTexts(page).nav).toHaveText('Decks')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  })

  test('two quick picks end on the second, whichever dictionary lands last', async ({ page }) => {
    await mockBilingualSite(page, [localeTag('en'), PSEUDO_LOCALE, SECOND_LOCALE])
    await fulfillJson(page, `**/locales/${SECOND_LOCALE}.json`, SECOND_CATALOG)
    const first = await holdRoute(page, `**/locales/${PSEUDO_LOCALE}.json`)
    const writes = await recordLocaleWrites(page)
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    const nav = chromeTexts(page).nav

    await pickLanguage(page, PSEUDO_LOCALE)
    await first.arrived
    await pickLanguage(page, SECOND_LOCALE)

    await expect(nav).toHaveText(SECOND_NAV)
    await expect.poll(() => storedLocale(page)).toBe(SECOND_LOCALE)

    // The superseded pick's dictionary arrives after the second has landed.
    const landed = page.waitForResponse(`**/locales/${PSEUDO_LOCALE}.json`)
    first.release()
    await (await landed).finished()

    // Picking it again uses the dictionary the superseded run fetched: the
    // page relabels with no second request.
    await pickLanguage(page, PSEUDO_LOCALE)
    await expectPseudo(nav, true)
    expect(first.requests()).toBe(1)
    // The superseded pick never landed: nothing stored it in between.
    expect(await writes()).toEqual([SECOND_LOCALE, PSEUDO_LOCALE])
  })

  test('picking a language again after its dictionary failed asks for it again', async ({
    page,
  }) => {
    const dictionary = await failPseudoDictionary(page)
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    await pickLanguage(page, PSEUDO_LOCALE)
    await expect.poll(() => dictionary.requests()).toBe(1)
    await expect(languageSelect(page)).toHaveValue('en')

    await pickLanguage(page, PSEUDO_LOCALE)
    await expect.poll(() => dictionary.requests()).toBe(2)
    await expect(languageSelect(page)).toHaveValue('en')
  })

  test('a page opened while a picked dictionary loads renders in the language in force, then relabels', async ({
    page,
  }) => {
    const held = await holdRoute(page, `**/locales/${PSEUDO_LOCALE}.json`)
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await markPage(page)

    await pickLanguage(page, PSEUDO_LOCALE)
    await held.arrived
    await page.evaluate(() => {
      window.location.hash = '#/collections'
    })

    // The collections index is built at once, in English: the switch holds nothing.
    await expect(page).toHaveURL(/#\/collections$/)
    const title = page.locator('h1.section-title')
    await expect(title).toHaveText('My Collections')

    held.release()
    await expectPseudo(title, true)
    await expectPseudo(chromeTexts(page).nav, true)
    await expectNotReloaded(page)
  })

  test('the picker keeps the page’s language when a live index re-ask changes the offered locales', async ({
    page,
  }) => {
    // A live (same-origin) backend, so a re-ask writes the index it answers.
    let offered: LocaleTag[] = [localeTag('en'), PSEUDO_LOCALE]
    await fulfillJson(page, '**/index.json', () =>
      makeSiteIndex({
        decks: [makeDeckSummary({ slug: DECK_SLUG, name: 'Test Filter Deck', cardCount: 6 })],
        priceSources: ['tcgplayer', 'cardmarket'],
        availableLocales: offered,
        apiBaseUrl: '',
      }),
    )
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    await pickLanguage(page, PSEUDO_LOCALE)
    await expectPseudo(chromeTexts(page).nav, true)

    offered = [localeTag('en'), PSEUDO_LOCALE, SECOND_LOCALE]
    const reask = page.waitForResponse((response) => response.url().endsWith('/index.json'))
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await (await reask).finished()

    await expect(languageSelect(page).locator('option')).toHaveCount(3)
    await expect(languageSelect(page)).toHaveValue(PSEUDO_LOCALE)
    await expectPseudo(chromeTexts(page).nav, true)
  })

  test('a link with ?locale= can be switched away from', async ({ page }) => {
    await page.goto(`${DECK_HASH}?locale=${PSEUDO_LOCALE}`)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })
    const label = chromeTexts(page).toolbarLabel
    await expectPseudo(label, true)

    await pickLanguage(page, localeTag('en'))

    await expect(label).toHaveText('Group:')
    await expect(languageSelect(page)).toHaveValue('en')
    await expect.poll(() => storedLocale(page)).toBe('en')
  })

  test('hides itself when the site ships a single locale', async ({ page }) => {
    await mockBilingualSite(page, [localeTag('en')])
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    // Folded or not, the picker is in neither place: open the ⚙ row first
    // when the header has one, so the absence is not merely "folded away".
    await settleLayout(page)
    const toggle = page.locator('.header-utility-toggle')
    if (await toggle.isVisible()) {
      await toggle.click()
      await expect(page.locator('.site-header-utility .btn-edit')).toBeVisible()
    } else {
      await expect(page.locator('.site-header-main .btn-edit')).toBeVisible()
    }
    await expect(languageSelect(page)).toHaveCount(0)
    await expectPseudo(chromeTexts(page).toolbarLabel, false)
  })
})

test.describe('public site language switch — tiles keep their state', () => {
  test('a flipped double-faced card stays flipped while its type heading relabels', async ({
    page,
  }) => {
    // The DFC deck, on a site that publishes both English and the pseudo-locale
    // (registered after the helper, so this index wins).
    await mockPublicSiteDeckWithDoubleFacedCard(page)
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        decks: [makeDeckSummary({ slug: 'test-dfc-deck', name: 'Test DFC Deck', cardCount: 3 })],
        useScryfallImgUrls: true,
        availableLocales: [localeTag('en'), PSEUDO_LOCALE],
      }),
    )
    await fulfillJson(page, `**/locales/${PSEUDO_LOCALE}.json`, pseudoCatalog())
    await page.goto('#/deck/test-dfc-deck')
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    // Grouped by type, the default: the DFC's front face is a creature.
    const creatures = page.locator('[data-section="type:creature"]')
    const dfc = creatures.locator('.card-item[data-name="werewolf front // werewolf back"]')
    await expect(creatures.locator('.section-divider h2')).toHaveText('Creature')
    await dfc.locator('.card-binder').hover()
    await dfc.locator('.card-flip-btn').click()
    await expect(dfc.locator('.card-flip')).toHaveClass(/flipped/)

    await pickLanguage(page, PSEUDO_LOCALE)

    await expectPseudo(creatures.locator('.section-divider h2'), true)
    // The switch re-sorts the groups (display collation reads the locale); the
    // sections are kept by position, so the tile — and its face — survive.
    await expect(dfc.locator('.card-flip')).toHaveClass(/flipped/)
  })
})

test.describe('public site language switch — the editors’ own refusals', () => {
  test('relabels a refused tag in Edit Tags, the shape rule nested', async ({ page }) => {
    // The tagged collection, on a site that publishes both English and the
    // pseudo-locale (registered after the helper, so this index wins).
    await mockPublicSiteCollectionWithTags(page)
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        collections: [
          makeCollectionSummary({
            slug: 'tag-binder',
            name: 'Tag Binder',
            cardCount: 4,
            totalPrice: 4.0,
          }),
        ],
        availableLocales: [localeTag('en'), PSEUDO_LOCALE],
      }),
    )
    await fulfillJson(page, `**/locales/${PSEUDO_LOCALE}.json`, pseudoCatalog())
    await enterEditMode(page, '#/collection/tag-binder')

    const dialog = await openEditTags(page, page.locator('.card-item[data-name="ramp rock"]'))
    // Validated as it is typed, in the browser: the tag rule's own message,
    // held unrendered and rendered in the JSX.
    await dialog.locator('#tags-prompt-input').fill('a#b')
    const error = dialog.locator('.form-error')
    await expect(error).toContainText('Invalid tag "a#b"')
    await markPage(page)

    await pickLanguage(page, PSEUDO_LOCALE)
    await expectPseudo(error, true)
    const rule = pseudoCatalog()['domain.card.tag.shapeRule']
    if (typeof rule !== 'string') throw new Error('domain.card.tag.shapeRule is not a string')
    await expect(error).toContainText(rule)
    // The value is the owner's own text, untouched.
    await expect(error).toContainText('"a#b"')
    await expectNotReloaded(page)
  })
})

test.describe('public site language switch — the trade board', () => {
  test('relabels a list-less trade row’s lookup-source tag', async ({ page }) => {
    // The trade fixtures on a site that publishes both English and the
    // pseudo-locale. No list holds this card, so a static site resolves it on
    // Scryfall and the row's tag names that backend.
    await mockPublicSiteForTrade(page, { availableLocales: [localeTag('en'), PSEUDO_LOCALE] })
    await fulfillJson(page, `**/locales/${PSEUDO_LOCALE}.json`, pseudoCatalog())
    await page.goto('/#/trade?rightSideScryfall=x1@trade-crypt-id')

    const row = page.locator('.trade-col[data-side="right"] .trade-row').first()
    const tag = row.locator('.src-tag')
    await expect(tag).toHaveText('Scryfall')
    await markPage(page)

    await pickLanguage(page, PSEUDO_LOCALE)

    // The row holds the backend's code; only its wording follows the switch.
    await expectPseudo(tag, true)
    await expect(row.locator('.trade-row-name-text')).toContainText('Mana Crypt')
    await expectNotReloaded(page)
  })
})

test.describe('public site language switch — the configured language', () => {
  // A browser asking for no language the site ships, so the index's own
  // `uiLocale` is the tier that decides.
  test.use({ locale: 'fr-FR' })

  test('the site boots in the index’s uiLocale without remembering it', async ({ page }) => {
    await mockPublicSiteDeckForFilters(page)
    await fulfillJson(
      page,
      '**/index.json',
      makeSiteIndex({
        decks: [makeDeckSummary({ slug: DECK_SLUG, name: 'Test Filter Deck', cardCount: 6 })],
        availableLocales: [localeTag('en'), PSEUDO_LOCALE],
        uiLocale: PSEUDO_LOCALE,
      }),
    )
    await fulfillJson(page, `**/locales/${PSEUDO_LOCALE}.json`, pseudoCatalog())

    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    await expectPseudo(chromeTexts(page).nav, true)
    await expect(page.locator('html')).toHaveAttribute('lang', PSEUDO_LOCALE)
    await revealLanguageSelect(page)
    await expect(languageSelect(page)).toHaveValue(PSEUDO_LOCALE)
    // The configured default is not a choice: nothing is stored for it.
    expect(await storedLocale(page)).toBeNull()
  })
})

test.describe('public site language switch — a picker built while a dictionary loads', () => {
  // Phone width: the picker lives in the ⚙ row, which is built each time it opens.
  test.use({ viewport: { width: 390, height: 844 } })

  test('names the pick, then the language it lands in', async ({ page }) => {
    await mockBilingualSite(page)
    const held = await holdRoute(page, `**/locales/${PSEUDO_LOCALE}.json`)
    await page.goto(DECK_HASH)
    await page.waitForSelector('[data-view]', { timeout: 15_000 })

    await pickLanguage(page, PSEUDO_LOCALE)
    await held.arrived
    // Close the ⚙ row and open it again: a new picker is built during the flight.
    const toggle = page.locator('.header-utility-toggle')
    await toggle.click()
    await expect(languageSelect(page)).toHaveCount(0)
    await toggle.click()

    await expect(languageSelect(page)).toHaveValue(PSEUDO_LOCALE)
    // The page itself is still in English (the ⚙ toggle's own label).
    await expect(toggle).not.toHaveAttribute('aria-label', PSEUDO_TEXT)

    held.release()
    await expect(toggle).toHaveAttribute('aria-label', PSEUDO_TEXT)
    await expect(languageSelect(page)).toHaveValue(PSEUDO_LOCALE)
  })
})
