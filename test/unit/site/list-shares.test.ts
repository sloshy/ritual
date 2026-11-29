import { describe, expect, spyOn, test } from 'bun:test'
import {
  buildListShareKeys,
  createListShareCache,
  loadShare,
  pruneOwnShareSelections,
  shareIndexFor,
  shareListsExcluding,
  type ListShareCache,
  type ListShareSource,
  type ShareEntryRef,
} from '../../../src/site/list-shares'
import {
  createDefaultCardFilters,
  type CardFilters,
  type ListShareKeys,
} from '../../../src/site/card-filters'
import type { CardFiltersControl } from '../../../src/site/useCardFilters'
import {
  listRefKey,
  type CombinedListRef,
  type ListRefKey,
  type NamedListRef,
} from '../../../src/list-view/combined-list'
import type { ScryfallCard } from '../../../src/scryfall/types'
import { makeScryfallCard } from '../../test-utils'

describe('buildListShareKeys', () => {
  test('a pinned entry contributes its own set:cn, lowercased', () => {
    const keys = buildListShareKeys([{ name: 'Shifty', set: 'MKM', collectorNumber: '507A' }], {})
    expect([...keys.printings]).toEqual(['mkm:507a'])
    expect([...keys.names]).toEqual(['shifty'])
  })

  test('an unpinned entry resolved through the cards map uses the resolved printing', () => {
    const cards: Record<string, ScryfallCard | null> = {
      'Lightning Bolt': makeScryfallCard({
        name: 'Lightning Bolt',
        set: 'lea',
        collector_number: '161',
      }),
    }
    const keys = buildListShareKeys([{ name: 'Lightning Bolt' }], cards)
    expect([...keys.printings]).toEqual(['lea:161'])
    expect([...keys.names]).toEqual(['lightning bolt'])
  })

  test('an unpinned, unresolvable entry gets a name key only', () => {
    const keys = buildListShareKeys([{ name: 'Mystery Card' }], {})
    expect([...keys.names]).toEqual(['mystery card'])
    expect(keys.printings.size).toBe(0)
  })

  test('names prefer the resolved Scryfall name over the entry name', () => {
    // The entry omits the back face; the resolved card carries the full name,
    // and the key is the front face of that.
    const cards: Record<string, ScryfallCard | null> = {
      Fire: makeScryfallCard({ name: 'Fire // Ice', set: 'apc', collector_number: '128' }),
    }
    const keys = buildListShareKeys([{ name: 'Fire' }], cards)
    expect([...keys.names]).toEqual(['fire'])
    expect([...keys.printings]).toEqual(['apc:128'])
  })

  test('names fold the front face, case, and diacritics', () => {
    const entries: ShareEntryRef[] = [
      { name: 'Fire // Ice', set: 'apc', collectorNumber: '128' },
      { name: 'Jötun Grunt' },
    ]
    const keys = buildListShareKeys(entries, {})
    expect([...keys.names].sort()).toEqual(['fire', 'jotun grunt'])
  })

  test('a pinned entry whose printing has an explicit null in the map keeps its own pin', () => {
    // The build recorded "looked for, not in the cache" for the pin. Were the
    // explicit null not honored, the lookup would fall through to the NAME
    // key, which here holds a DIFFERENT card entirely — so both the name and
    // the pin surviving proves the null stopped the fallback.
    const keys = buildListShareKeys(
      [{ name: 'Lightning Bolt', set: 'lea', collectorNumber: '161' }],
      {
        'lea:161': null,
        'Lightning Bolt': makeScryfallCard({
          name: 'Fire // Ice',
          set: 'm10',
          collector_number: '146',
        }),
      },
    )
    expect([...keys.printings]).toEqual(['lea:161'])
    expect([...keys.names]).toEqual(['lightning bolt'])
  })

  test('a language token resolves the set:cn@lang object', () => {
    // The `@ja` key holds the Japanese scan whose name field differs; the
    // entry's language token is what routes the lookup to it.
    const cards: Record<string, ScryfallCard | null> = {
      'neo:99': makeScryfallCard({ name: 'Wrong Object', set: 'neo', collector_number: '99' }),
      'neo:99@ja': makeScryfallCard({
        name: 'Right // Object',
        set: 'neo',
        collector_number: '99',
      }),
    }
    const keys = buildListShareKeys(
      [{ name: 'Fallback Name', set: 'neo', collectorNumber: '99', language: 'ja' }],
      cards,
    )
    expect([...keys.names]).toEqual(['right'])
    expect([...keys.printings]).toEqual(['neo:99'])
  })
})

/** A controllable source: resolves each load on demand and counts calls per key. */
type FakeSource = {
  source: ListShareSource
  calls: Map<ListRefKey, number>
  resolve: (key: ListRefKey, keys: ListShareKeys | null) => void
}

function makeFakeSource(): FakeSource {
  const calls = new Map<ListRefKey, number>()
  const resolvers = new Map<ListRefKey, (keys: ListShareKeys | null) => void>()
  const source: ListShareSource = {
    load(ref: CombinedListRef): Promise<ListShareKeys | null> {
      const key = listRefKey(ref)
      calls.set(key, (calls.get(key) ?? 0) + 1)
      return new Promise((res) => resolvers.set(key, res))
    },
  }
  return {
    source,
    calls,
    resolve: (key, keys) => {
      const res = resolvers.get(key)
      if (!res) throw new Error(`no in-flight load for ${key}`)
      resolvers.delete(key)
      res(keys)
    },
  }
}

function shareKeys(names: string[]): ListShareKeys {
  return { names: new Set(names), printings: new Set() }
}

/** A fresh cache over a fresh fake source — the arrange step of every cache test. */
type CacheSetup = { fake: FakeSource; cache: ListShareCache }

function newCache(): CacheSetup {
  const fake = makeFakeSource()
  return { fake, cache: createListShareCache(fake.source) }
}

/** Read a loaded entry, failing the test if it is absent or 'failed'. */
function loadedEntry(cache: ListShareCache, key: ListRefKey): ListShareKeys {
  const entry = cache.loaded.get(key)
  if (entry === undefined || entry === 'failed') {
    throw new Error(`expected loaded keys for ${key}, got ${String(entry)}`)
  }
  return entry
}

describe('loadShare', () => {
  test('loads the key once and caches the result', async () => {
    const { fake, cache } = newCache()
    const done = loadShare(cache, 'deck:a')
    expect(fake.calls.get('deck:a')).toBe(1)
    expect(cache.loaded.has('deck:a')).toBe(false)
    fake.resolve('deck:a', shareKeys(['bolt']))
    await done
    expect(loadedEntry(cache, 'deck:a').names.has('bolt')).toBe(true)
    // Cached: nothing to wait for, and no second request.
    expect(loadShare(cache, 'deck:a')).toBeUndefined()
    expect(fake.calls.get('deck:a')).toBe(1)
  })

  test('a key asked for again while it is out is requested once', async () => {
    const { fake, cache } = newCache()
    const first = loadShare(cache, 'deck:a')
    const second = loadShare(cache, 'deck:a')
    expect(second).toBe(first)
    expect(fake.calls.get('deck:a')).toBe(1)
    fake.resolve('deck:a', shareKeys(['bolt']))
    await Promise.all([first, second])
    expect(cache.inFlight.size).toBe(0)
  })

  test("a null answer caches 'failed' and is not retried", async () => {
    const { fake, cache } = newCache()
    const done = loadShare(cache, 'deck:broken')
    fake.resolve('deck:broken', null)
    await done
    expect(cache.loaded.get('deck:broken')).toBe('failed')
    expect(cache.inFlight.size).toBe(0)
    expect(loadShare(cache, 'deck:broken')).toBeUndefined()
    expect(fake.calls.get('deck:broken')).toBe(1)
  })

  test("a rejecting source settles, caches 'failed', and is not retried", async () => {
    let calls = 0
    const cache = createListShareCache({
      load(): Promise<ListShareKeys | null> {
        calls++
        return Promise.reject(new Error('boom'))
      },
    })
    const logged = spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Resolves rather than rejecting: the page's index waits on it.
      await loadShare(cache, 'deck:a')
      expect(cache.loaded.get('deck:a')).toBe('failed')
      expect(cache.inFlight.size).toBe(0)
      expect(loadShare(cache, 'deck:a')).toBeUndefined()
      expect(calls).toBe(1)
      expect(logged).toHaveBeenCalledTimes(1)
    } finally {
      logged.mockRestore()
    }
  })

  test('a malformed token is skipped without calling the source', () => {
    const { fake, cache } = newCache()
    // Malformed tokens can only arrive as unvalidated strings (hand-edited
    // URLs), which is exactly what the cast reproduces.
    for (const key of ['nonsense', 'deck:', ':x', 'unknown:slug'] as ListRefKey[]) {
      expect(loadShare(cache, key)).toBeUndefined()
    }
    expect(fake.calls.size).toBe(0)
    expect(cache.loaded.size).toBe(0)
    expect(cache.inFlight.size).toBe(0)
  })
})

describe('shareIndexFor', () => {
  async function cacheHolding(entries: [ListRefKey, ListShareKeys | null][]): Promise<CacheSetup> {
    const { fake, cache } = newCache()
    const loads = entries.flatMap(([key]) => loadShare(cache, key) ?? [])
    for (const [key, keys] of entries) fake.resolve(key, keys)
    await Promise.all(loads)
    return { fake, cache }
  }

  test("holds the selected keys' cached loads, failures included, and nothing unloaded", async () => {
    const { cache } = await cacheHolding([
      ['deck:a', shareKeys(['bolt'])],
      ['deck:b', null],
      ['deck:c', shareKeys(['ring'])],
    ])
    const index = shareIndexFor(cache, ['deck:a', 'deck:b', 'deck:unloaded'], new Map())
    expect([...index.keys()]).toEqual(['deck:a', 'deck:b'])
    expect(index.get('deck:a')).toBe(cache.loaded.get('deck:a'))
    expect(index.get('deck:b')).toBe('failed')
  })

  test('answers prev while the same keys hold the same loads, a new index when one lands', async () => {
    const { fake, cache } = await cacheHolding([['deck:a', shareKeys(['bolt'])]])
    const prev = shareIndexFor(cache, ['deck:a'], new Map())
    expect(shareIndexFor(cache, ['deck:a'], prev)).toBe(prev)
    // `deck:x` is selected but unloaded: still exactly prev's loads.
    expect(shareIndexFor(cache, ['deck:a', 'deck:x'], prev)).toBe(prev)

    const landing = loadShare(cache, 'deck:x')
    fake.resolve('deck:x', shareKeys(['ring']))
    await landing
    const landed = shareIndexFor(cache, ['deck:a', 'deck:x'], prev)
    expect(landed).not.toBe(prev)
    expect([...landed.keys()]).toEqual(['deck:a', 'deck:x'])
  })

  test('a new index when a key leaves', async () => {
    const { cache } = await cacheHolding([
      ['deck:a', shareKeys(['bolt'])],
      ['deck:b', shareKeys(['ring'])],
    ])
    const both = shareIndexFor(cache, ['deck:a', 'deck:b'], new Map())
    const shrunk = shareIndexFor(cache, ['deck:b'], both)
    expect(shrunk).not.toBe(both)
    expect([...shrunk.keys()]).toEqual(['deck:b'])
  })

  test('a same-size swap is a new index holding only the new key', async () => {
    const { cache } = await cacheHolding([
      ['deck:a', shareKeys(['bolt'])],
      ['deck:b', shareKeys(['ring'])],
    ])
    const prev = shareIndexFor(cache, ['deck:a'], new Map())
    const swapped = shareIndexFor(cache, ['deck:b'], prev)
    expect(swapped).not.toBe(prev)
    expect([...swapped.keys()]).toEqual(['deck:b'])
  })
})

describe('shareListsExcluding', () => {
  const lists: NamedListRef[] = [
    { type: 'deck', slug: 'alpha', name: 'Alpha' },
    { type: 'collection', slug: 'alpha', name: 'Alpha Binder' },
    { type: 'deck', slug: 'beta', name: 'Beta' },
  ]

  test('drops exactly the self list and returns its key', () => {
    const result = shareListsExcluding(lists, { type: 'deck', slug: 'alpha' })
    expect(result.selfKey).toBe('deck:alpha')
    expect(result.others.map(listRefKey)).toEqual(['collection:alpha', 'deck:beta'])
  })

  test('a same-slug list of another type is kept', () => {
    const result = shareListsExcluding(lists, { type: 'collection', slug: 'alpha' })
    expect(result.others.map(listRefKey)).toEqual(['deck:alpha', 'deck:beta'])
  })

  test('undefined lists yield empty others, with the self key still resolved', () => {
    const result = shareListsExcluding(undefined, { type: 'wanted', slug: 'wish' })
    expect(result.others).toEqual([])
    expect(result.selfKey).toBe('wanted:wish')
  })
})

describe('pruneOwnShareSelections', () => {
  /** A filters control fake that records every patch `update` receives. */
  type FakeFiltersControl = { control: CardFiltersControl; patches: Partial<CardFilters>[] }

  function fakeFiltersControl(
    sharedWith: ListRefKey[],
    notSharedWith: ListRefKey[],
  ): FakeFiltersControl {
    const filters: CardFilters = { ...createDefaultCardFilters(), sharedWith, notSharedWith }
    const patches: Partial<CardFilters>[] = []
    const control: CardFiltersControl = {
      filters,
      update: (patch) => {
        patches.push(patch)
        Object.assign(filters, patch)
      },
      reset: () => {},
      resetEpoch: () => 0,
      activeCount: () => 0,
      narrowingCount: () => 0,
    }
    return { control, patches }
  }

  test('removes the self key from both selections in one update', () => {
    const { control, patches } = fakeFiltersControl(
      ['deck:self', 'deck:other'],
      ['deck:self', 'collection:binder'],
    )
    pruneOwnShareSelections(control, 'deck:self')
    expect(patches.length).toBe(1)
    expect(control.filters.sharedWith).toEqual(['deck:other'])
    expect(control.filters.notSharedWith).toEqual(['collection:binder'])
  })

  test('writes nothing when no chip names the self key', () => {
    const { control, patches } = fakeFiltersControl(['deck:other'], ['collection:binder'])
    pruneOwnShareSelections(control, 'deck:self')
    expect(patches.length).toBe(0)
  })

  test('the untouched selection keeps its array identity', () => {
    const notShared = ['collection:binder' as ListRefKey]
    const { control } = fakeFiltersControl(['deck:self'], notShared)
    pruneOwnShareSelections(control, 'deck:self')
    expect(control.filters.sharedWith).toEqual([])
    expect(control.filters.notSharedWith).toBe(notShared)
  })
})
