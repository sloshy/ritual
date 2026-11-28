import type { Locator } from '@playwright/test'
import { expect } from './test'

/** An element carrying a test-only expando, to tell a kept node from a remounted one. */
type MarkedElement = HTMLElement & { nodeIdentityMark?: boolean }

/** Mark the element the locator resolves to, so {@link expectSameNode} can find it again. */
export async function markNode(locator: Locator): Promise<void> {
  await locator.evaluate((el: MarkedElement) => {
    el.nodeIdentityMark = true
  })
}

/** Assert the locator still resolves to the node {@link markNode} marked, not a remounted copy. */
export async function expectSameNode(locator: Locator): Promise<void> {
  const marked = await locator.evaluate((el: MarkedElement) => el.nodeIdentityMark === true)
  expect(marked, 'the element was unmounted and rebuilt since it was marked').toBe(true)
}
