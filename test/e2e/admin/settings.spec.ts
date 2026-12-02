import { test, expect } from '../helpers/test'
import { type Page, type Route } from '@playwright/test'
import type { ConfigResponse } from '../../../src/admin/api/config'
import { defaultSiteSelection } from '../../../src/config/list-selection'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { openAdminPage, openDeckWithCards, openListEditor, selectList } from '../helpers/editor-nav'
import { apiMessage } from '../../../src/api/result'
import { failFirst } from '../helpers/fail-first'
import { fulfillJson, fulfillJsonRoute } from '../helpers/fulfill'
import { holdRoute } from '../helpers/hold'
import {
  expectNotReloaded,
  markPage,
  offerLocales,
  PSEUDO_LOCALE,
  setLocale,
} from '../helpers/i18n'
import { localeTag } from '../../../src/i18n/locale-tag-message'
import {
  mockAdminCollectionLoadApi,
  mockCollectionsApi,
  mockConfigApi,
  mockStatusApi,
  mockTotpApi,
  MOCK_CONFIG,
  serveConfigApi,
} from '../helpers/mock-admin'

type ConfigPutBody = {
  defaultLanguage?: string
  defaultPriceSource?: string
  priceSources?: string[]
  defaultCategories?: string[]
  cacheSource?: string
  cacheFeedUrl?: string
  cacheDir?: string
  searchDebounceMs?: number
  updateCheck?: boolean
  admin?: {
    gitEnabled?: boolean
    gitAutoCommit?: boolean
    trustProxy?: boolean
    trustedProxies?: string[]
  }
  site?: {
    includeDecks?: string[]
    includeCollections?: string[]
    includeWantedLists?: string[]
    excludeDecks?: string[]
    excludeCollections?: string[]
    excludeWantedLists?: string[]
    apiBaseUrl?: string
    bannedPrintings?: string[]
    sellMode?: boolean
    theme?: string
    themeFiles?: string[]
  }
}

test.describe('Settings Page', () => {
  test.beforeEach(async ({ page }) => {
    await mockConfigApi(page)
    await mockTotpApi(page)
    await mockStatusApi(page)
    await gotoAdminDashboard(page)
    await openAdminPage(page, 'Settings')
  })

  test('directory path inputs are pre-populated from config', async ({ page }) => {
    const main = page.locator('main')
    await expect(
      main.locator('input[name="decksDir"], input[placeholder*="decks" i]').first(),
    ).toHaveValue(MOCK_CONFIG.decksDir)
    await expect(
      main.locator('input[name="collectionsDir"], input[placeholder*="collection" i]').first(),
    ).toHaveValue(MOCK_CONFIG.collectionsDir)
    await expect(main.locator('select[name="defaultPriceSource"]')).toHaveValue(
      MOCK_CONFIG.defaultPriceSource,
    )
    await expect(main.locator('input[name="cacheLockTimeoutSeconds"]')).toHaveValue(
      String(MOCK_CONFIG.cacheLockTimeoutSeconds),
    )
    await expect(main.locator('select[name="cacheSource"]')).toHaveValue(MOCK_CONFIG.cacheSource)
    await expect(main.locator('select[name="defaultLanguage"]')).toHaveValue(
      MOCK_CONFIG.defaultLanguage,
    )
    await expect(main.locator('input[name="cacheFeedUrl"]')).toHaveValue('')
    await expect(main.locator('input[name="searchDebounceMs"]')).toHaveValue(
      String(MOCK_CONFIG.searchDebounceMs),
    )
    // Sell mode is stored by presence: this config has no `site.sellMode`, so
    // the box reads unticked. Its ticked half is the prefill describe below.
    await expect(main.locator('input[name="sellMode"]')).not.toBeChecked()
  })

  test('editing the search debounce persists the new value', async ({ page }) => {
    const main = page.locator('main')
    await main.locator('input[name="searchDebounceMs"]').fill('250')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    expect(body.searchDebounceMs).toBe(250)
  })

  test('turning the update check off persists false', async ({ page }) => {
    const main = page.locator('main')
    const box = main.locator('input[name="updateCheck"]')
    await expect(box).toBeChecked()
    await box.uncheck()

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    expect(body.updateCheck).toBe(false)
  })

  test('changing the default language persists the selected code', async ({ page }) => {
    const main = page.locator('main')
    await main.locator('select[name="defaultLanguage"]').selectOption('ja')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    expect(body.defaultLanguage).toBe('ja')
  })

  test('public-site include lists default to the wildcard and exclude lists are empty', async ({
    page,
  }) => {
    const main = page.locator('main')
    await expect(main.locator('textarea[name="includeDecks"]')).toHaveValue('*')
    await expect(main.locator('textarea[name="includeCollections"]')).toHaveValue('*')
    await expect(main.locator('textarea[name="includeWantedLists"]')).toHaveValue('*')
    await expect(main.locator('textarea[name="excludeDecks"]')).toHaveValue('')
    await expect(main.locator('textarea[name="excludeCollections"]')).toHaveValue('')
    await expect(main.locator('textarea[name="excludeWantedLists"]')).toHaveValue('')
  })

  test('switching cache source to feed and setting a feed URL persists both', async ({ page }) => {
    const main = page.locator('main')
    await main.locator('select[name="cacheSource"]').selectOption('feed')
    await main.locator('input[name="cacheFeedUrl"]').fill('https://feed.example.com/feed.json')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    expect(body.cacheSource).toBe('feed')
    expect(body.cacheFeedUrl).toBe('https://feed.example.com/feed.json')
  })

  test('clearing an existing cache feed URL sends an empty string, not omitting the field', async ({
    page,
  }) => {
    // Serve a config that already has a cacheFeedUrl set, so clearing it is a
    // real state transition rather than a no-op on an already-empty field.
    await fulfillJson(page, '**/api/config', (route: Route): ConfigResponse => ({
      success: true,
      config:
        route.request().method() === 'GET'
          ? { ...MOCK_CONFIG, cacheFeedUrl: 'https://feed.example.com/feed.json' }
          : MOCK_CONFIG,
    }))
    await page.reload()
    // A reload resets the hash-routed SPA to the dashboard; navigate back.
    await openAdminPage(page, 'Settings')

    const main = page.locator('main')
    await expect(main.locator('input[name="cacheFeedUrl"]')).toHaveValue(
      'https://feed.example.com/feed.json',
    )
    await main.locator('input[name="cacheFeedUrl"]').fill('')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    // The field must round-trip as an explicit empty string so the admin API's
    // "empty clears cacheFeedUrl" branch actually fires — omitting the key
    // entirely would silently keep the old value.
    expect(body.cacheFeedUrl).toBe('')
  })

  test('the card cache folder starts empty (the shared cache) and saves what is typed', async ({
    page,
  }) => {
    const main = page.locator('main')
    const input = main.locator('input[name="cacheDir"]')
    await expect(input).toHaveValue('')
    await input.fill('cache')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const body = JSON.parse((await requestPromise).postData() ?? '{}') as ConfigPutBody
    expect(body.cacheDir).toBe('cache')
  })

  test('clearing a stored cache folder sends an empty string, returning to the shared cache', async ({
    page,
  }) => {
    await fulfillJson(page, '**/api/config', (route: Route): ConfigResponse => ({
      success: true,
      config:
        route.request().method() === 'GET' ? { ...MOCK_CONFIG, cacheDir: 'cache' } : MOCK_CONFIG,
    }))
    await page.reload()
    await openAdminPage(page, 'Settings')

    const input = page.locator('main input[name="cacheDir"]')
    await expect(input).toHaveValue('cache')
    await input.fill('')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await page.locator('main button:has-text("Save")').click()
    const body = JSON.parse((await requestPromise).postData() ?? '{}') as ConfigPutBody
    // Explicitly '', so the API's empty-clears branch fires; omitting the key keeps the old value.
    expect(body.cacheDir).toBe('')
  })

  test('toggling an admin setting persists under the nested admin key', async ({ page }) => {
    const main = page.locator('main')
    await main.locator('label:has-text("Enable Git integration") input[type="checkbox"]').check()

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    expect(body.admin?.gitEnabled).toBe(true)
  })

  test('turning trustProxy on with a trusted proxies list persists both, one entry per line', async ({
    page,
  }) => {
    const main = page.locator('main')
    const proxies = main.locator('textarea[name="trustedProxies"]')
    await main
      .locator('label:has-text("Trust reverse proxy headers") input[type="checkbox"]')
      .check()
    await proxies.fill('172.30.0.0/24\nfd00::/8')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    expect(body.admin?.trustProxy).toBe(true)
    expect(body.admin?.trustedProxies).toEqual(['172.30.0.0/24', 'fd00::/8'])
  })

  test('toggling the Price Stores checkboxes persists priceSources in canonical order', async ({
    page,
  }) => {
    const main = page.locator('main')
    // The fixture stores ['tcgplayer', 'cardmarket']. Ticking Cardhoarder and
    // then Card Kingdom must persist canonical order, not click order.
    await main.locator('input[name="priceSource-cardhoarder"]').check()
    await main.locator('input[name="priceSource-cardkingdom"]').check()

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    expect(body.priceSources).toEqual(['tcgplayer', 'cardmarket', 'cardkingdom', 'cardhoarder'])
  })

  test('editing Default Categories persists defaultCategories as a comma-separated vocabulary', async ({
    page,
  }) => {
    const main = page.locator('main')
    const field = main.locator('input[name="defaultCategories"]')
    // Pre-populated from the fixture's ['Ramp', 'Draw', 'Removal'].
    await expect(field).toHaveValue('Ramp, Draw, Removal')
    await field.fill('Ramp, Board Wipes')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    // Order preserved, and the space inside a name is part of it.
    expect(body.defaultCategories).toEqual(['Ramp', 'Board Wipes'])

    // The field keeps the *typed* text rather than the canonical spelling: a
    // controlled binding would rewrite `Ramp,` back to `Ramp` mid-typing.
    await field.fill('')
    await field.pressSequentially('Ramp,')
    await expect(field).toHaveValue('Ramp,')

    // A refused draft stays in the field, is explained, and is not committed —
    // the save still carries the last vocabulary that parsed.
    // A control character is the one thing a comma-split name can still hold
    // that the rule refuses; `fill` because a key press cannot type one.
    await field.fill('Ramp, b\u0001ad')
    await expect(field).toHaveValue('Ramp, b\u0001ad')
    await expect(main.locator('.form-error')).toContainText('Invalid category')

    const secondRequest = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const second = JSON.parse((await secondRequest).postData() ?? '{}') as ConfigPutBody
    expect(second.defaultCategories).toEqual(['Ramp'])
  })

  test('a saved Default Categories draft is shown in its canonical spelling', async ({ page }) => {
    const main = page.locator('main')
    const field = main.locator('input[name="defaultCategories"]')
    await expect(field).toHaveValue('Ramp, Draw, Removal')

    // Typed spelling is kept while editing…
    await field.fill('Ramp,Board  Wipes')
    await expect(field).toHaveValue('Ramp,Board  Wipes')
    await main.locator('button:has-text("Save")').click()
    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
    // …and an untouched draft takes the parsed, canonical form once saved.
    await expect(field).toHaveValue('Ramp, Board Wipes')
  })

  test('the form is locked while a save is in flight', async ({ page }) => {
    const main = page.locator('main')
    const field = main.locator('input[name="defaultCategories"]')
    const decksDir = main.locator('input[name="decksDir"]')
    const save = main.locator('button.btn-primary', { hasText: /^Sav/ })
    await expect(field).toHaveValue('Ramp, Draw, Removal')

    const put = await holdRoute(page, '**/api/config', { method: 'PUT' })
    await field.fill('Ramp,Board  Wipes')
    await save.click()
    await put.arrived

    // Nothing can be typed while the save is out, so nothing typed can be lost
    // when it lands: every control is disabled, the two-factor block's too.
    await expect(save).toHaveText('Saving...')
    await expect(save).toBeDisabled()
    await expect(field).toBeDisabled()
    await expect(decksDir).toBeDisabled()
    await expect(main.locator('button', { hasText: 'Set Up TOTP' })).toBeDisabled()

    // The save also waits for the status re-read it asks for: the form stays
    // locked, with no success line, until that has answered too.
    const status = await holdRoute(page, '**/api/status')
    put.release()
    await status.arrived
    await expect(save).toBeDisabled()
    await expect(field).toBeDisabled()
    await expect(main.locator('.alert-success')).toHaveCount(0)

    status.release()
    await expect(main.locator('.alert-success')).toHaveText('Settings saved')
    await expect(field).toBeEnabled()
    await expect(decksDir).toBeEnabled()
    await expect(save).toHaveText('Save Settings')
  })

  test('a refused save shows the server’s words and keeps the typed values', async ({ page }) => {
    const main = page.locator('main')
    const decksDir = main.locator('input[name="decksDir"]')
    const save = main.locator('button.btn-primary', { hasText: /^Sav/ })
    await failFirst(page, '**/api/config', {
      method: 'PUT',
      status: 400,
      body: { success: false, ...apiMessage('admin.api.config.notString', { key: 'decksDir' }) },
    })

    await decksDir.fill('my-decks')
    await save.click()

    await expect(main.locator('.alert-error')).toHaveText('"decksDir" must be a string')
    await expect(main.locator('.alert-success')).toHaveCount(0)
    await expect(decksDir).toBeEnabled()
    await expect(decksDir).toHaveValue('my-decks')
    await expect(save).toHaveText('Save Settings')
    await expect(save).toBeEnabled()

    // The refusal does not stick: the next save goes through.
    await save.click()
    await expect(main.locator('.alert-success')).toHaveText('Settings saved')
    await expect(main.locator('.alert-error')).toHaveCount(0)
  })

  test('editing public-site include and exclude lists persists to the config and shows success', async ({
    page,
  }) => {
    const main = page.locator('main')
    await main.locator('textarea[name="includeDecks"]').fill('Izzet Storm\nBlack Panther')
    await main.locator('textarea[name="excludeDecks"]').fill('Old Brew')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    expect(body.site?.includeDecks).toEqual(['Izzet Storm', 'Black Panther'])
    expect(body.site?.excludeDecks).toEqual(['Old Brew'])
    // Untouched include lists keep the wildcard default.
    expect(body.site?.includeCollections).toEqual(['*'])
    expect(body.site?.includeWantedLists).toEqual(['*'])
    // Untouched exclude lists stay empty.
    expect(body.site?.excludeCollections).toEqual([])
    // A successful PUT surfaces the success alert.
    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })
  })

  test('editing banned default printings persists to the config', async ({ page }) => {
    const main = page.locator('main')
    await main.locator('textarea[name="bannedPrintings"]').fill('SLD:123\nMH2:42')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const request = await requestPromise
    const body = JSON.parse(request.postData() ?? '{}') as ConfigPutBody
    expect(body.site?.bannedPrintings).toEqual(['SLD:123', 'MH2:42'])
  })

  test('setting and clearing the API base URL persists and unsets site.apiBaseUrl', async ({
    page,
  }) => {
    const main = page.locator('main')
    const input = main.locator('input[name="apiBaseUrl"]')
    await input.fill('https://ritual-api.example.com')

    const setRequestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const setBody = JSON.parse((await setRequestPromise).postData() ?? '{}') as ConfigPutBody
    expect(setBody.site?.apiBaseUrl).toBe('https://ritual-api.example.com')

    // Clearing the input drops the key entirely (fully static site), rather
    // than sending the same-origin empty string.
    await input.fill('')
    const clearRequestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const clearBody = JSON.parse((await clearRequestPromise).postData() ?? '{}') as ConfigPutBody
    expect(clearBody.site ?? {}).not.toHaveProperty('apiBaseUrl')
  })

  test('typing a list one entry per line keeps the newline', async ({ page }) => {
    const main = page.locator('main')
    const proxies = main.locator('textarea[name="trustedProxies"]')
    // Typed key by key, as a person does: the list is stored when the field is
    // left, so the newline being typed is not normalised away under the cursor.
    await proxies.click()
    await proxies.pressSequentially('10.0.0.1\n10.0.0.2')
    await expect(proxies).toHaveValue('10.0.0.1\n10.0.0.2')

    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const body = JSON.parse((await requestPromise).postData() ?? '{}') as ConfigPutBody
    expect(body.admin?.trustedProxies).toEqual(['10.0.0.1', '10.0.0.2'])
  })

  test('the default price store saves the picked store, and Auto clears it', async ({ page }) => {
    const main = page.locator('main')
    const select = main.locator('select[name="defaultPriceSource"]')
    await select.selectOption('cardkingdom')

    const setRequest = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const setBody = JSON.parse((await setRequest).postData() ?? '{}') as ConfigPutBody
    expect(setBody.defaultPriceSource).toBe('cardkingdom')
    await expect(main.locator('.alert-success')).toHaveText('Settings saved')

    // Auto is the empty option; the route reads an empty string as "clear".
    await select.selectOption('')
    const clearRequest = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const clearBody = JSON.parse((await clearRequest).postData() ?? '{}') as ConfigPutBody
    expect(clearBody.defaultPriceSource).toBe('')
  })

  test('picking a site theme persists site.theme, and picking default unsets it', async ({
    page,
  }) => {
    const main = page.locator('main')
    const select = main.locator('select[name="siteTheme"]')
    await expect(select).toHaveValue('default')
    await select.selectOption('izzet-inverted')

    const setRequestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const setBody = JSON.parse((await setRequestPromise).postData() ?? '{}') as ConfigPutBody
    expect(setBody.site?.theme).toBe('izzet-inverted')

    await select.selectOption('default')
    const clearRequestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    const clearBody = JSON.parse((await clearRequestPromise).postData() ?? '{}') as ConfigPutBody
    expect(clearBody.site ?? {}).not.toHaveProperty('theme')
  })
})

test.describe('Settings Page — site key prefill', () => {
  test.beforeEach(async ({ page }) => {
    // Serve a config that already has a stored (lowercase) banned printing,
    // sell mode on, a custom site theme, and the update check off (the default is on), so each
    // prefill path is exercised. PUTs echo the plain mock config back.
    await fulfillJson(page, '**/api/config', (route: Route): ConfigResponse => ({
      success: true,
      config:
        route.request().method() === 'GET'
          ? {
              ...MOCK_CONFIG,
              updateCheck: false,
              site: {
                ...defaultSiteSelection(),
                bannedPrintings: ['sld:123'],
                sellMode: true,
                theme: 'my-palette',
                themeFiles: ['themes/my-palette.json'],
              },
            }
          : MOCK_CONFIG,
    }))
    await mockTotpApi(page)
    await mockStatusApi(page, true)
    await gotoAdminDashboard(page)
    await openAdminPage(page, 'Settings')
  })

  test('prefills stored banned printings with the set code uppercased', async ({ page }) => {
    await expect(page.locator('main textarea[name="bannedPrintings"]')).toHaveValue('SLD:123')
  })

  test('a custom site.theme is kept as the selected option', async ({ page }) => {
    const select = page.locator('main select[name="siteTheme"]')
    await expect(select).toHaveValue('my-palette')
    // Picking a built-in and changing your mind keeps the custom option.
    await select.selectOption('izzet')
    await select.selectOption('my-palette')
    await expect(select).toHaveValue('my-palette')

    // Saving sends the custom theme back with the files that make it valid.
    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/api/config') && req.method() === 'PUT',
    )
    await page.locator('main button:has-text("Save")').click()
    const body = JSON.parse((await requestPromise).postData() ?? '{}') as ConfigPutBody
    expect(body.site).toMatchObject({
      theme: 'my-palette',
      themeFiles: ['themes/my-palette.json'],
    })
  })

  test('the sell mode checkbox reflects the stored site.sellMode', async ({ page }) => {
    await expect(page.locator('main input[name="sellMode"]')).toBeChecked()
  })

  test('the update check checkbox reflects a stored updateCheck: false', async ({ page }) => {
    await expect(page.locator('main input[name="updateCheck"]')).not.toBeChecked()
  })
})

test.describe('Settings Page — failed reads', () => {
  test.beforeEach(async ({ page }) => {
    await mockConfigApi(page)
    await mockTotpApi(page)
    await mockStatusApi(page)
    await gotoAdminDashboard(page)
  })

  test('a settings load that fails offers Try again under the heading', async ({ page }) => {
    // Every read fails while the flag is up: the shell re-asks the same URL on
    // navigation, so failing only the first request would race the page's own.
    let failing = true
    await page.route('**/api/config', async (route) => {
      if (failing && route.request().method() === 'GET') {
        await fulfillJsonRoute(route, { success: false }, 500)
      } else await route.fallback()
    })
    await openAdminPage(page, 'Settings')

    const failed = page.locator('main .section-heading + .load-failed')
    const retry = failed.locator('button', { hasText: 'Try again' })
    await expect(failed).toContainText('Failed to load config')
    await expect(page.locator('main input[name="decksDir"]')).toHaveCount(0)

    // A retry that fails again shows the failure again, with its button.
    const reread = page.waitForResponse(
      (res) => res.url().includes('/api/config') && res.request().method() === 'GET',
    )
    await retry.click()
    await reread
    await expect(failed).toContainText('Failed to load config')
    await expect(retry).toBeVisible()
    await expect(page.locator('main input[name="decksDir"]')).toHaveCount(0)

    failing = false
    await retry.click()
    await expect(page.locator('main input[name="decksDir"]')).toHaveValue(MOCK_CONFIG.decksDir)
    await expect(page.locator('main .load-failed')).toHaveCount(0)
  })

  test('a two-factor status that cannot be read is shown, not read as off', async ({ page }) => {
    await failFirst(page, '**/api/totp/status')
    await openAdminPage(page, 'Settings')

    const main = page.locator('main')
    await expect(main.locator('input[name="decksDir"]')).toHaveValue(MOCK_CONFIG.decksDir)
    const failed = main.locator('h3:has-text("Two-Factor Authentication") + .load-failed')
    await expect(failed).toContainText('Could not read the two-factor status')
    await expect(main.locator('button', { hasText: 'Set Up TOTP' })).toHaveCount(0)

    await failed.locator('button', { hasText: 'Try again' }).click()
    await expect(main.locator('button', { hasText: 'Set Up TOTP' })).toBeEnabled()
    await expect(main.locator('.load-failed')).toHaveCount(0)
  })
})

test.describe('Settings Page — interface language', () => {
  test('the select shows the stored locale when it is not the first offered', async ({ page }) => {
    await offerLocales(page, ['en', PSEUDO_LOCALE])
    // The interface stays English: the pin outranks the stored setting, which
    // is what this select edits.
    await setLocale(page, localeTag('en'))
    await mockConfigApi(page, { uiLocale: PSEUDO_LOCALE })
    await mockTotpApi(page)
    await mockStatusApi(page)
    await gotoAdminDashboard(page)
    await openAdminPage(page, 'Settings')

    const select = page.locator('main select[name="uiLocale"]')
    await expect(select.locator('option')).toHaveCount(2)
    await expect(select).toHaveValue(PSEUDO_LOCALE)
  })
})

test.describe('Settings Page — the default price store', () => {
  test('saving another default store moves the header picker and the next editor, with no reload', async ({
    page,
  }) => {
    // MOCK_CONFIG offers TCGplayer and Cardmarket and opens on Cardmarket.
    await serveConfigApi(page)
    await mockTotpApi(page)
    await mockStatusApi(page)
    await mockCollectionsApi(page)
    await mockAdminCollectionLoadApi(page)
    await gotoAdminDashboard(page)
    const picker = page.locator('#price-store')
    await expect(picker).toHaveValue('cardmarket')

    await openAdminPage(page, 'Settings')
    await page.locator('main select[name="defaultPriceSource"]').selectOption('tcgplayer')
    await markPage(page)
    await page.locator('main button:has-text("Save")').click()
    await expect(page.locator('main .alert-success')).toHaveText('Settings saved')
    await expect(picker).toHaveValue('tcgplayer')
    await expectNotReloaded(page)

    await openListEditor(page, 'collection')
    await selectList(page, 'collection', 'test-collection')
    await page.locator('[data-view="list"]').click()
    const pricedRow = page
      .locator('.card-list')
      .filter({ has: page.getByText('Priced Card', { exact: true }) })
    await expect(pricedRow.locator('.list-price')).toHaveText('$3.50')
  })
})

test.describe('Settings Page — a status re-read that fails', () => {
  test.beforeEach(async ({ page }) => {
    await mockConfigApi(page)
    await mockTotpApi(page)
    // A server offering sell mode, so the sell surfaces have something to lose.
    await mockStatusApi(page, true)
    await gotoAdminDashboard(page)
  })

  test('a save whose status re-read fails keeps the app and its sell surfaces', async ({
    page,
  }) => {
    // Registered after boot, so it fails the save's re-read, not the boot read.
    const reads = await failFirst(page, '**/api/status')
    await openAdminPage(page, 'Settings')
    await page.locator('main button:has-text("Save")').click()

    await expect(page.locator('main .alert-success')).toHaveText('Settings saved')
    expect(reads.reads()).toBe(1)
    await expect(page.locator('.admin-sidebar')).toBeVisible()

    // The last status the server gave still stands: sell mode is still offered.
    await openDeckWithCards(page, 'emberwild-aggro')
    await expect(page.locator('.toolbar-sell-toggle')).toHaveCount(1)
  })
})

/** Handles on the two-factor routes {@link mockTotpServer} stands up. */
type TotpServer = {
  /** Whether the server has two-factor sign-in on. */
  enabled: () => boolean
}

const TOTP_SECRET = 'JBSWY3DPEHPK3PXP'

/**
 * Stand in for the four two-factor routes, wired as the server has them:
 * verifying a code turns two-factor on, disabling turns it off, and the status
 * route reports the current state.
 */
async function mockTotpServer(page: Page, initiallyEnabled: boolean): Promise<TotpServer> {
  let enabled = initiallyEnabled
  await fulfillJson(page, '**/api/totp/status', () => ({ enabled }))
  await fulfillJson(
    page,
    '**/api/totp/setup',
    { success: true, secret: TOTP_SECRET, uri: `otpauth://totp/ritual?secret=${TOTP_SECRET}` },
    { method: 'POST' },
  )
  await fulfillJson(
    page,
    '**/api/totp/verify-setup',
    () => {
      enabled = true
      return { success: true, ...apiMessage('admin.api.totp.enabled') }
    },
    { method: 'POST' },
  )
  await fulfillJson(
    page,
    '**/api/totp/disable',
    () => {
      enabled = false
      return { success: true, ...apiMessage('admin.api.totp.disabled') }
    },
    { method: 'POST' },
  )
  return { enabled: () => enabled }
}

test.describe('Settings Page — two-factor sign-in', () => {
  const block = (page: Page) => ({
    error: page.locator('main h3:has-text("Two-Factor Authentication") + .alert-error'),
    success: page.locator('main h3:has-text("Two-Factor Authentication") + .alert-success'),
    on: page.locator('main .totp-status'),
    setUp: page.locator('main button', { hasText: 'Set Up TOTP' }),
    code: page.locator('main .totp-verify-row input'),
    verify: page.locator('main .totp-verify-row button'),
    disable: page.locator('main button.btn-danger'),
  })

  const open = async (page: Page, enabled: boolean): Promise<TotpServer> => {
    await mockConfigApi(page)
    await mockStatusApi(page)
    const server = await mockTotpServer(page, enabled)
    await gotoAdminDashboard(page)
    await openAdminPage(page, 'Settings')
    return server
  }

  test('setting up shows the secret; a held verify locks the code and lands enabled', async ({
    page,
  }) => {
    const server = await open(page, false)
    const totp = block(page)

    await totp.setUp.click()
    await expect(page.locator('main .code-display')).toHaveText(TOTP_SECRET)

    await totp.code.fill('123456')
    const verify = await holdRoute(page, '**/api/totp/verify-setup')
    await totp.verify.click()
    await verify.arrived
    await expect(totp.code).toBeDisabled()
    await expect(totp.verify).toBeDisabled()
    await expect(totp.verify).toHaveText('Verifying...')

    verify.release()
    await expect(totp.success).toHaveText(
      'TOTP enabled successfully. You will need to enter a code on next login.',
    )
    // The enabled state lands with the success line, not after it.
    expect(await totp.on.count()).toBe(1)
    await expect(totp.on).toHaveText('✓ TOTP is enabled')
    expect(server.enabled()).toBe(true)
  })

  test('a refused code shows the server’s words and keeps the setup and the code', async ({
    page,
  }) => {
    await open(page, false)
    const totp = block(page)
    await failFirst(page, '**/api/totp/verify-setup', {
      method: 'POST',
      status: 400,
      body: { success: false, ...apiMessage('admin.api.totp.codeInvalid') },
    })

    await totp.setUp.click()
    await totp.code.fill('654321')
    await totp.verify.click()

    await expect(totp.error).toHaveText(
      'Invalid TOTP code. Check your authenticator app and try again.',
    )
    await expect(page.locator('main .totp-setup')).toBeVisible()
    await expect(totp.code).toHaveValue('654321')
    await expect(totp.code).toBeEnabled()
    await expect(totp.on).toHaveCount(0)
  })

  test('a held disable shows Disabling…, then lands off', async ({ page }) => {
    const server = await open(page, true)
    const totp = block(page)
    await expect(totp.on).toBeVisible()

    const disable = await holdRoute(page, '**/api/totp/disable')
    await totp.disable.click()
    await disable.arrived
    await expect(totp.disable).toHaveText('Disabling...')
    await expect(totp.disable).toBeDisabled()

    disable.release()
    await expect(totp.success).toHaveText('TOTP disabled')
    await expect(totp.setUp).toBeEnabled()
    expect(server.enabled()).toBe(false)
  })

  test('a refused disable keeps two-factor on', async ({ page }) => {
    await open(page, true)
    const totp = block(page)
    await failFirst(page, '**/api/totp/disable', {
      method: 'POST',
      status: 400,
      body: { success: false, ...apiMessage('admin.api.totp.notEnabled') },
    })

    await totp.disable.click()
    await expect(totp.error).toHaveText('TOTP is not enabled')
    await expect(totp.on).toBeVisible()
    await expect(totp.disable).toBeEnabled()
    await expect(totp.setUp).toHaveCount(0)
  })
})
