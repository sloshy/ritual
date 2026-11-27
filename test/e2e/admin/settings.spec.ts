import { test, expect } from '../helpers/test'
import { type Route } from '@playwright/test'
import type { ConfigResponse } from '../../../src/admin/api/config'
import { defaultSiteSelection } from '../../../src/config/list-selection'
import { gotoAdminDashboard } from '../helpers/auth-helper'
import { fulfillJson } from '../helpers/fulfill'
import { mockConfigApi, mockStatusApi, mockTotpApi, MOCK_CONFIG } from '../helpers/mock-admin'

type ConfigPutBody = {
  defaultLanguage?: string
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
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Settings")').click()
    await expect(page.locator('.section-heading')).toContainText('Settings')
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
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Settings")').click()
    await expect(page.locator('.section-heading')).toContainText('Settings')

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
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Settings")').click()
    await expect(page.locator('.section-heading')).toContainText('Settings')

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

  test('Default Categories typed while a save is in flight survive the save landing', async ({
    page,
  }) => {
    const main = page.locator('main')
    const field = main.locator('input[name="defaultCategories"]')
    await expect(field).toHaveValue('Ramp, Draw, Removal')

    // Hold the PUT until the field has been edited again.
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/config', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      await held
      return route.fallback()
    })

    await field.fill('Ramp, Board Wipes')
    const response = page.waitForResponse(
      (res) => res.url().includes('/api/config') && res.request().method() === 'PUT',
    )
    await main.locator('button:has-text("Save")').click()
    await field.fill('Ramp, Tokens,')
    release()
    await response
    await expect(main.locator('.alert-success')).toBeVisible({ timeout: 5000 })

    // The newer draft keeps its typed spelling, trailing comma and all.
    await expect(field).toHaveValue('Ramp, Tokens,')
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
    await page.locator('.admin-sidebar .admin-nav-item:has-text("Settings")').click()
    await expect(page.locator('.section-heading')).toContainText('Settings')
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
