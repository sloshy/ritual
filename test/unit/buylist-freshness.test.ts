import { describe, expect, test } from 'bun:test'
import { BUYLIST_FEED_MAX_AGE_MS, buylistFeedIsStale } from '../../src/buylist'

describe('buylistFeedIsStale', () => {
  test('a feed is fresh right up to the max age, and stale past it', () => {
    const retrievedAt = 1785850800000

    expect(buylistFeedIsStale(retrievedAt, retrievedAt + BUYLIST_FEED_MAX_AGE_MS)).toBe(false)
    expect(buylistFeedIsStale(retrievedAt, retrievedAt + BUYLIST_FEED_MAX_AGE_MS + 1)).toBe(true)
  })
})
