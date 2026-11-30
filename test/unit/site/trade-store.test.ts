import { describe, test, expect } from 'bun:test'
import { createRoot } from 'solid-js'
import { createTradeBoard } from '../../../src/site/trade-store'
import { makeTradeSearchEntry } from '../../test-utils'
import { fakePromptHost } from '../../helpers/fake-prompt-host'

/**
 * The board store's own wiring: a side's add writes through the pure rules
 * (pinned in `trade-board.test.ts`) and answers whether it changed anything,
 * the two sides are separate, and the toast tells repeats apart. Wiring only:
 * under `bun test` Solid's server build reads a write back at once, so the
 * updater's same-frame behaviour is pinned in Playwright (a bulk add of
 * several copies).
 */

const makeEntry = makeTradeSearchEntry

describe('createTradeBoard', () => {
  test("wiring: a side's add answers whether it changed anything", () => {
    const board = createTradeBoard(fakePromptHost([]))
    const entry = makeEntry()
    expect(board.left.canAddMore(entry)).toBe(true)
    expect(board.left.add(entry)).toBe(true)
    expect(board.left.has(entry)).toBe(true)
    expect(board.left.canAddMore(entry)).toBe(false)
    expect(board.left.add(entry)).toBe(false)
    expect(board.left.cards()).toHaveLength(1)
  })

  test('wiring: the two sides are separate', () => {
    const board = createTradeBoard(fakePromptHost([]))
    const wanted = makeEntry({ sourceKind: 'wanted', sourceName: 'My Wanted' })
    board.right.add(wanted)
    expect(board.right.has(wanted)).toBe(true)
    expect(board.left.has(wanted)).toBe(false)
    expect(board.left.cards()).toHaveLength(0)
  })

  test('each toast is a new one, so the same card toasted twice shows twice', () => {
    createRoot((dispose) => {
      const board = createTradeBoard(fakePromptHost([]))
      board.showToast('Sol Ring', null)
      const first = board.toast()
      board.showToast('Sol Ring', null)
      expect(board.toast()?.name).toBe('Sol Ring')
      expect(board.toast()?.id).not.toBe(first?.id)
      // Disposing the board clears its toast timer.
      dispose()
    })
  })

  test('a shared link is claimed once until it is released', () => {
    const board = createTradeBoard(fakePromptHost([]))
    expect(board.claimLink('a=1')).toBe(true)
    expect(board.claimLink('a=1')).toBe(false)
    expect(board.claimLink('a=2')).toBe(true)
    board.releaseLink()
    expect(board.claimLink('a=2')).toBe(true)
  })
})
