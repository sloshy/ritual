import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../helpers/test'
import { mockPublicSiteForQuickSwitchWithPrimer } from '../helpers/mock-public-site'
import { enterEditMode, gotoList } from '../helpers/list-ui'
import { urlHash } from '../helpers/hash'

/** Three headed sections, each long enough that the next starts below the fold. */
const TALL_PRIMER = [
  '## Game plan',
  ...Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the plan.\n`),
  '## Mulligans',
  ...Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the mulligans.\n`),
  '### Sideboard',
  'Last words.',
].join('\n')

const readMore = (page: Page): Locator =>
  page.locator('.deck-primer').getByRole('button', { name: 'Read more' })

/** The Sideboard section's heading, inside the primer. */
const sideboard = (page: Page): Locator => page.locator('.primer-content #sideboard')

test.describe('Deck primer', () => {
  test.describe('a tall primer', () => {
    test.beforeEach(async ({ page }) => {
      await mockPublicSiteForQuickSwitchWithPrimer(page, TALL_PRIMER)
    })

    test('a primer with headings expands, and a contents link scrolls to its section', async ({
      page,
    }) => {
      await gotoList(page, '#/deck/mono-red-aggro')
      await readMore(page).click()

      await expect(page.locator('.primer-content h2#game-plan')).toHaveText('Game plan')
      await expect(page.locator('.primer-content h3#sideboard')).toHaveText('Sideboard')
      await expect(page.locator('.primer-toc a')).toHaveText([
        'Game plan',
        'Mulligans',
        'Sideboard',
      ])
      await expect(sideboard(page)).not.toBeInViewport()

      const entry = page.locator('.primer-toc a', { hasText: 'Sideboard' })
      await entry.click()
      await expect.poll(() => urlHash(page)).toBe('#/deck/mono-red-aggro/primer/sideboard')
      await expect(sideboard(page)).toBeInViewport()

      // A second click on the same entry scrolls again: the address does not change.
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(sideboard(page)).not.toBeInViewport()
      await entry.click()
      await expect(sideboard(page)).toBeInViewport()
    })

    test('a link to a primer section opens the primer at that section', async ({ page }) => {
      await page.goto('#/deck/mono-red-aggro/primer/sideboard')
      await expect(page.locator('.primer-content h2#game-plan')).toBeVisible()
      await expect(sideboard(page)).toBeInViewport()
      await expect(page.locator('main .load-failed')).toHaveCount(0)
    })

    test('in the editor a contents link scrolls to its section and the editor stays', async ({
      page,
    }) => {
      await enterEditMode(page, '#/deck/mono-red-aggro')
      await readMore(page).click()
      await expect(page.locator('.primer-toc a')).toHaveText([
        'Game plan',
        'Mulligans',
        'Sideboard',
      ])
      await expect(sideboard(page)).not.toBeInViewport()

      await page.locator('.primer-toc a', { hasText: 'Sideboard' }).click()
      await expect(sideboard(page)).toBeInViewport()
      await expect.poll(() => urlHash(page)).toBe('#/deck/mono-red-aggro/primer/sideboard')
      await expect(page.locator('.edit-banner')).toBeVisible()
    })
  })

  test('a contents entry for a heading with no id does nothing and raises no error', async ({
    page,
  }) => {
    await mockPublicSiteForQuickSwitchWithPrimer(
      page,
      [
        '## [[Lightning Bolt]]',
        ...Array.from({ length: 40 }, (_, i) => `Paragraph ${i} about the card.\n`),
        '## Sideboard',
        'Last words.',
      ].join('\n'),
    )
    await gotoList(page, '#/deck/mono-red-aggro')
    await readMore(page).click()
    await expect(page.locator('.primer-toc a')).toHaveCount(2)
    await expect(sideboard(page)).not.toBeInViewport()

    // The card-link heading's id is empty: its entry has no section to bring into view.
    await page.locator('.primer-toc a').first().click()
    await page.locator('.primer-toc a', { hasText: 'Sideboard' }).click()
    await expect(sideboard(page)).toBeInViewport()
  })

  test('a heading line with no text does not hang the page', async ({ page }) => {
    await mockPublicSiteForQuickSwitchWithPrimer(
      page,
      [
        '## Game plan',
        'Attack early.',
        '## ',
        'Keep attacking.',
        '### Sideboard',
        'Last words.',
      ].join('\n'),
    )
    await gotoList(page, '#/deck/mono-red-aggro')
    await readMore(page).click()
    await expect(page.locator('.primer-content h2#game-plan')).toHaveText('Game plan')
    await expect(page.locator('.primer-content h3#sideboard')).toHaveText('Sideboard')
    await expect(page.locator('.primer-toc a')).toHaveText(['Game plan', 'Sideboard'])
  })
})
