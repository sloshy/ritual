import { expect } from './test'
import type { Locator, Page, Route } from '@playwright/test'
import type { ScryfallCard } from '../../../src/scryfall/types'
import { fulfillJson } from './fulfill'

/**
 * Shared steps for the admin editor's list-metadata and custom-art dialog specs
 * (`set-label`, `list-image`, `custom-art`): a one-card collection's load body,
 * two such collections for a metadata write that answers after another list
 * was selected, the "one card edit, then save" step that reads back the content hash the
 * session sends, and the check that a dialog stays put while its save is out.
 */

/** A collection's full load body holding one copy of `card` as `&1`, with no default labels. */
export function collectionLoadBody(slug: string, contentHash: string, card: ScryfallCard): unknown {
  return {
    success: true,
    slug,
    view: 'full',
    contentHash,
    entries: [
      {
        name: card.name,
        set: card.set,
        collectorNumber: card.collector_number,
        finish: 'nonfoil',
        condition: 'NM',
        price: 2,
        fileOrder: 0,
        section: 'Main',
        cardId: 1,
      },
    ],
    sectionOrder: ['Main'],
    cards: { [`${card.set}:${card.collector_number}`]: card },
    printings: { [card.name]: [card] },
    symbolMap: {},
    totalCount: 1,
    warnings: [],
  }
}

/** One of the two collections {@link mockTwoCollections} serves. */
export type MockedCollection = {
  slug: string
  /** The one card the collection holds, as `&1`. */
  card: ScryfallCard
}

/** The two-collection setup of the metadata dialogs' "answer after another list" specs. */
export type TwoCollections = {
  /** Loaded with hash `hash-a`; its metadata write answers `hash-a2`. */
  a: MockedCollection
  /** Loaded with hash `hash-b`. */
  b: MockedCollection
  /** What B's load body carries beyond the one card (its default labels, its cover). */
  bFrontMatter: Record<string, unknown>
  /** The front matter A's metadata write answers with. */
  aWritten: Record<string, unknown>
}

/**
 * Mock the collection index with A and B, their load bodies and A's metadata
 * write. A hold on A's metadata route goes after this (see `holdRoute`).
 */
export async function mockTwoCollections(page: Page, setup: TwoCollections): Promise<void> {
  await fulfillJson(
    page,
    '**/api/collections',
    {
      collections: [
        { slug: setup.a.slug, name: setup.a.slug },
        { slug: setup.b.slug, name: setup.b.slug },
      ],
    },
    { method: 'GET' },
  )
  await fulfillJson(
    page,
    `**/api/collection/${setup.a.slug}`,
    collectionLoadBody(setup.a.slug, 'hash-a', setup.a.card),
  )
  await fulfillJson(page, `**/api/collection/${setup.b.slug}`, {
    ...(collectionLoadBody(setup.b.slug, 'hash-b', setup.b.card) as Record<string, unknown>),
    ...setup.bFrontMatter,
  })
  await fulfillJson(page, `**/api/metadata/collection/${setup.a.slug}`, {
    success: true,
    slug: setup.a.slug,
    frontMatter: setup.aWritten,
    contentHash: 'hash-a2',
  })
}

/**
 * Give the first tile one label through its context menu (`label` is the
 * picker row, e.g. "To keep" in a collection or "Proxy" in a deck), save, and
 * return the `contentHash` the save request carried.
 */
export async function contentHashOfNextSave(
  page: Page,
  listType: 'deck' | 'collection',
  slug: string,
  label: string,
): Promise<string> {
  let sent: string | undefined
  await fulfillJson(page, `**/api/${listType}/${slug}/save`, (route: Route) => {
    sent = (route.request().postDataJSON() as { contentHash?: string }).contentHash
    return { success: true, message: 'Saved', contentHash: 'after-save', effects: [] }
  })
  await page.locator('.card-item').first().locator('.edit-btn-context').click()
  await page.locator('.card-context-menu button', { hasText: 'Set Label…' }).click()
  await page.locator('.move-picker-item', { hasText: label }).click()
  await expect(page.locator('.changes-badge')).toHaveText('1')
  await page.locator('.btn-save').click()
  await expect.poll(() => sent).toBeDefined()
  return sent!
}

/**
 * Assert that the dialog holding `panel` cannot be left while its save is
 * held: Cancel is disabled and Escape leaves it open. A dismissed dialog keeps
 * `[open]` for its exit animation, so "still open" is `[open]` without
 * `is-closing`, checked after two frames have given a dismissal time to land.
 */
export async function expectLockedWhileSaving(page: Page, panel: Locator): Promise<void> {
  await expect(panel.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }),
  )
  const shell = page.locator('dialog.modal-shell', { has: panel })
  await expect(shell).toHaveAttribute('open', '')
  await expect(shell).not.toHaveClass(/is-closing/)
}
