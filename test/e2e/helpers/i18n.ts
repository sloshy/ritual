import { expect } from './test'
import { type Locator, type Page } from '@playwright/test'
import { openHeaderUtility } from './list-ui'
import { pseudoLocalize } from '../../../scripts/generate-locales'
import { en, type MessageKey } from '../../../src/i18n/messages/en'
import { enMeta } from '../../../src/i18n/messages/en.meta'
import type { LocaleCatalog, LocaleTag } from '../../../src/i18n/types'
import { LOCALE_STORAGE_KEY, type LocaleOverride } from '../../../src/i18n/runtime'
import { localeTag } from '../../../src/i18n/locale-tag-message'
import type { AdminLocalesOverride } from '../../../src/admin/site/admin-locales'
import { fulfillJson, fulfillJsonRoute } from './fulfill'

/**
 * Pin the page's UI locale through the `__ritualLocale__` seam
 * (`src/i18n/runtime.ts`), the same three-tier shape as
 * {@link disableSearchDebounce} and {@link setDefaultLanguage}: it beats the
 * `?locale=` query, `localStorage`, `navigator.languages` and the site's baked
 * default, so a spec can assert against one language without a build flag or a
 * mocked config.
 *
 * Call it before the page navigates — the init script runs on each document
 * load, so it also survives `page.reload()`.
 *
 * **Not** for testing the language *switcher*. The override always wins, which
 * is exactly what makes it useless for a runtime switch: with it set, picking
 * another language in the UI would be overruled on the next read. A spec that
 * switches at runtime drives the switcher (or `?locale=`) instead — see
 * `public-site/locale-switch.spec.ts`.
 */
export async function setLocale(page: Page, tag: LocaleTag): Promise<void> {
  await page.addInitScript((locale: string) => {
    ;(window as unknown as LocaleOverride).__ritualLocale__ = locale
  }, tag)
}

/**
 * The pseudo-locale every locale spec switches to.
 *
 * `en-XA` is generated from English by `scripts/generate-locales.ts`: accented
 * substitutes, padded ~40% longer, and bracketed. The brackets are the point —
 * any text still rendering as plain ASCII after a switch is a string that never
 * went through `t()`.
 */
export const PSEUDO_LOCALE: LocaleTag = localeTag('en-XA')

/**
 * A bracketed run — the `[…]` wrapper `generate-locales.ts` puts around every
 * pseudo-localized message.
 *
 * Deliberately a *containment* test rather than `^\[.*\]$`: most chrome
 * elements wrap their message next to a decorative glyph (`▾`, `↑↓`) or a
 * count badge, and anchoring would fail on the glyph rather than on the string
 * under test.
 */
export const PSEUDO_TEXT = /\[[^[\]]+\]/

/**
 * The pseudo-locale dictionary both switch specs serve to the page.
 *
 * Built lazily and memoized: it is derived from the ~2,900-key English catalog,
 * and each spec file would otherwise pay for its own copy at import time.
 */
let cachedCatalog: LocaleCatalog | undefined
export function pseudoCatalog(): LocaleCatalog {
  cachedCatalog ??= pseudoLocalize(en, enMeta)
  return cachedCatalog
}

/** One plain-string message of {@link pseudoCatalog}, placeholders unfilled. */
export function pseudoString(key: MessageKey): string {
  const value = pseudoCatalog()[key]
  if (typeof value !== 'string') throw new Error(`${key} is not a plain-string message`)
  return value
}

/**
 * Answer the pseudo-locale's dictionary only once the returned `release` is
 * called, so a spec can prove the page re-renders text it painted *before* the
 * dictionary arrived. Registered last, it wins over any earlier handler for the
 * same file (Playwright matches route handlers in reverse registration order).
 */
export async function holdPseudoDictionary(page: Page): Promise<() => void> {
  let release: () => void = () => undefined
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**/locales/${PSEUDO_LOCALE}.json`, async (route) => {
    await released
    await fulfillJsonRoute(route, pseudoCatalog())
  })
  return release
}

/** A dictionary route that answers 404, and how often it was asked. */
export type FailedDictionary = {
  /** How many requests for the dictionary have arrived so far. */
  requests: () => number
}

/**
 * Answer the pseudo-locale's dictionary with a 404, counting the requests.
 * Registered last, it wins over any earlier handler for the same file.
 */
export async function failPseudoDictionary(page: Page): Promise<FailedDictionary> {
  let requests = 0
  await page.route(`**/locales/${PSEUDO_LOCALE}.json`, (route) => {
    requests += 1
    return route.fulfill({ status: 404, body: 'missing' })
  })
  return { requests: () => requests }
}

/** The language stored under the key the shell's `boot.js` reads, or null when none is. */
export function storedLocale(page: Page): Promise<string | null> {
  return page.evaluate((key) => localStorage.getItem(key), LOCALE_STORAGE_KEY)
}

/**
 * Store `tag` as the remembered language before every document load, as a
 * pick in an earlier visit would have. Call it before the page navigates.
 */
export async function rememberLocale(page: Page, tag: string): Promise<void> {
  await page.addInitScript(
    ([key, value]) => {
      localStorage.setItem(key, value)
    },
    [LOCALE_STORAGE_KEY, tag] as const,
  )
}

/** The header's language `<select>`. Hidden entirely when one locale ships. */
export function languageSelect(page: Page): Locator {
  return page.locator('.language-switcher select')
}

/**
 * Make the header's language picker reachable, opening the ⚙ row when the
 * header has folded it (it often has on a bilingual site: the picker needs the
 * room). Call it on its own only before opening a panel that an outside click
 * would close — the click on ⚙ is one; otherwise use {@link pickLanguage}.
 */
export async function revealLanguageSelect(page: Page): Promise<void> {
  await openHeaderUtility(page, languageSelect(page))
}

/** Switch the UI language through the header's picker, wherever it sits. */
export async function pickLanguage(page: Page, tag: string): Promise<void> {
  await revealLanguageSelect(page)
  await languageSelect(page).selectOption(tag)
}

/**
 * Assert a locator's text is (or is not) pseudo-localized — i.e. whether it went
 * through the catalog at all. `toContainText`, not an anchored match: most chrome
 * elements render their message beside a decorative glyph or a count badge.
 */
export async function expectPseudo(locator: Locator, pseudo: boolean): Promise<void> {
  if (pseudo) await expect(locator).toContainText(PSEUDO_TEXT)
  else await expect(locator).not.toContainText(PSEUDO_TEXT)
}

/** The `window` property {@link markPage} sets and {@link expectNotReloaded} reads. */
type SpecMarker = { __localeSpecMarker__?: number }

/**
 * Stamp a marker on `window` that a document reload would wipe. Paired with
 * {@link expectNotReloaded}, it is what makes a switch spec's assertions evidence
 * of a **re-render** rather than of a fresh boot in the new language.
 */
export async function markPage(page: Page): Promise<void> {
  await page.evaluate(() => {
    ;(window as unknown as SpecMarker).__localeSpecMarker__ = 1
  })
}

/** Assert the marker {@link markPage} set is still there. */
export async function expectNotReloaded(page: Page): Promise<void> {
  expect(await page.evaluate(() => (window as unknown as SpecMarker).__localeSpecMarker__)).toBe(1)
}

/**
 * Advertise a locale set to the admin app and answer for its dictionary.
 *
 * The admin's locale list is baked into the bundle from
 * `src/generated/locales.ts` (the same module that decides which files
 * `ritual admin` writes into `.admin-dist/locales/`), so a spec exercising the
 * *switcher* has to widen it through the `__ritualAdminLocales__` seam. The
 * dictionary itself is served by route interception, exactly as the public
 * spec serves `locales/en-XA.json`.
 */
export async function offerLocales(page: Page, tags: string[]): Promise<void> {
  await page.addInitScript((locales: string[]) => {
    ;(window as unknown as AdminLocalesOverride).__ritualAdminLocales__ = locales
  }, tags)
  await fulfillJson(page, `**/locales/${PSEUDO_LOCALE}.json`, pseudoCatalog())
}
