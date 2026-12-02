import { describe, expect, test } from 'bun:test'
import {
  createAdminListShareSource,
  type AdminListBodyLoader,
} from '../../../src/admin/site/share-source'
import { AdminApiError } from '../../../src/admin/site/api-client'
import type { ListType } from '../../../src/list/list-type'
import { captureConsole } from '../../helpers/capture'

/** A requested list, as the loader was asked for it. */
type LoadRequest = { listType: ListType; slug: string }

/** A loader answering a fixed body, recording what it was asked for. */
type FixedLoader = { loader: AdminListBodyLoader; requests: LoadRequest[] }

function fixedLoader(body: unknown): FixedLoader {
  const requests: LoadRequest[] = []
  return {
    requests,
    loader: (listType, slug) => {
      requests.push({ listType, slug })
      // A synthetic body carrying only the fields the share source reads.
      return Promise.resolve(body as never)
    },
  }
}

describe('createAdminListShareSource', () => {
  test('the deck branch flattens sections and builds keys from the load body', async () => {
    const { loader, requests } = fixedLoader({
      deck: {
        sections: [
          {
            name: 'Mainboard',
            cards: [{ name: 'Lightning Bolt', set: 'LEA', collectorNumber: '161' }],
          },
          { name: 'Sideboard', cards: [{ name: 'Mystery Card' }] },
        ],
      },
      cards: {},
    })
    const source = createAdminListShareSource(loader)
    const keys = await source.load({ type: 'deck', slug: 'my deck' })
    expect(requests).toEqual([{ listType: 'deck', slug: 'my deck' }])
    expect(keys).not.toBeNull()
    expect([...(keys?.printings ?? [])]).toEqual(['lea:161'])
    expect([...(keys?.names ?? [])].sort()).toEqual(['lightning bolt', 'mystery card'])
  })

  test.each(['collection', 'wanted'] as const)(
    'the flat-list branch reads entries directly (%s)',
    async (type) => {
      const { loader, requests } = fixedLoader({
        entries: [{ name: 'Sol Ring', set: 'c21', collectorNumber: '263' }],
        cards: {},
      })
      const source = createAdminListShareSource(loader)
      const keys = await source.load({ type, slug: 'binder' })
      expect(requests).toEqual([{ listType: type, slug: 'binder' }])
      expect([...(keys?.printings ?? [])]).toEqual(['c21:263'])
      expect([...(keys?.names ?? [])]).toEqual(['sol ring'])
    },
  )

  test.each([
    [
      'a refusal the server worded',
      new AdminApiError(
        { message: 'not found' },
        {
          status: 404,
          reason: 'HTTP 404',
          body: { success: false, message: 'not found' },
          worded: true,
        },
      ),
      0,
    ],
    ['a thrown error', new Error('offline'), 1],
  ])('%s yields null, and only an unworded failure is logged', async (_label, error, logged) => {
    const source = createAdminListShareSource(() => Promise.reject(error))

    const run = await captureConsole(['error'], () =>
      Promise.all([
        source.load({ type: 'deck', slug: 'gone' }),
        source.load({ type: 'collection', slug: 'gone' }),
      ]),
    )

    expect(run.result).toEqual([null, null])
    expect(run.lines.error).toHaveLength(logged * 2)
  })
})
