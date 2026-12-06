import { type Page } from '@playwright/test'
import { expect } from './test'
import type { Finish } from '../../../src/card/finish-condition'
import type { CardLanguage } from '../../../src/card/card-language'
import type { DefaultLanguageOverride } from '../../../src/editor/default-language'
import type { SearchDebounceOverride } from '../../../src/config/search-debounce'

/**
 * Disable the card search autocomplete debounce for the page under test.
 *
 * `CardSearchModal` reads `window.__ritualSearchDebounceMs__` and otherwise
 * waits the configured/default debounce before firing autocomplete. Forcing 0
 * removes the wall-clock wait so search-result assertions don't race a real
 * timer under parallel load (the cause of intermittent failures). The override
 * takes precedence over any configured `searchDebounceMs`.
 *
 * Must be called before the page navigates (the init script runs on each
 * document load). It re-fires on `page.reload()`, which is harmless: it only
 * sets an idempotent constant.
 */
export async function disableSearchDebounce(page: Page): Promise<void> {
  await page.addInitScript(() => {
    ;(window as unknown as SearchDebounceOverride).__ritualSearchDebounceMs__ = 0
  })
}

/**
 * Pin the page's default card language through the `__ritualDefaultLanguage__`
 * seam (`src/editor/default-language.ts`), which always wins over any
 * configured value — so a spec can exercise "the default language is ja"
 * without a config file or a mocked config endpoint.
 *
 * Like {@link disableSearchDebounce}, call it before the page navigates: the
 * init script runs on each document load.
 */
export async function setDefaultLanguage(page: Page, code: CardLanguage): Promise<void> {
  await page.addInitScript((language: string) => {
    ;(window as unknown as DefaultLanguageOverride).__ritualDefaultLanguage__ = language
  }, code)
}

/** How {@link addCardFromSearch} walks the add dialog. */
export type AddCardWalk = {
  /**
   * Pick this finish on the finish & condition step. Without it the step is
   * accepted as the dialog preselects it.
   */
  finish?: Finish
  /**
   * Whether the dialog shows the finish & condition step for this card: a
   * collection always does, a deck only for a printing with more than one
   * finish. Defaults to true.
   */
  finishStep?: boolean
  /**
   * Click the first printing rather than take the highlighted cell: on a
   * wanted list the grid opens on "No specific printing".
   */
  clickPrinting?: boolean
}

/**
 * Add one copy of `name` through the editor's add dialog: open it with the
 * keyboard shortcut, search, take the first printing, then commit the finish
 * & condition step (picking `walk.finish` when given). The page must mock the
 * autocomplete and printings routes for `name`.
 */
export async function addCardFromSearch(
  page: Page,
  name: string,
  walk: AddCardWalk = {},
): Promise<void> {
  await page.keyboard.press('Control+Enter')
  const searchInput = page.locator('.search-modal input[type="text"]')
  await expect(searchInput).toBeVisible({ timeout: 5_000 })
  await searchInput.fill(name)
  await expect(page.locator('.search-result-item', { hasText: name })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.locator('.printing-select-card').first()).toBeVisible()
  if (walk.clickPrinting) await page.locator('.printing-select-card').first().click()
  else await page.keyboard.press('Enter')
  if (walk.finishStep ?? true) {
    await expect(page.locator('.modal-heading-flex')).toContainText('Set finish & condition')
    if (walk.finish !== undefined) {
      await page.locator(`.search-modal input[name="finish"][value="${walk.finish}"]`).check()
    }
    await page.getByRole('button', { name: 'Add Card', exact: true }).click()
  }
  await expect(page.locator('.modal-heading-flex')).toHaveCount(0, { timeout: 5_000 })
}
