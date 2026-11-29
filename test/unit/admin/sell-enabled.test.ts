import { afterEach, describe, expect, test } from 'bun:test'
import { sellModeEnabled, setSellModeEnabled } from '../../../src/admin/site/sell-enabled'
import { sellModeActive, setSellModeActive } from '../../../src/list-view/sell-mode'
import {
  quoteFor,
  requestBuylistQuotes,
  resetBuylistFetcher,
  resetBuylistQuotes,
} from '../../../src/list-view/buylist-quotes'
import { stubBuylistFetcher } from '../../test-utils'

/**
 * The admin SPA's sell-mode flag: fed from `GET /api/status`, which a Settings
 * save re-reads, so ticking **Offer sell mode** reveals the sell surfaces with
 * no reload.
 *
 * Signal reads only — Solid effects do not run under `bun test` (solid-js
 * resolves to its server build), and the module store is the layer these rules
 * live at anyway. The consumers' reaction to the flag is a Playwright concern
 * (`test/e2e/admin/sell-mode-gate.spec.ts`).
 */

afterEach(() => {
  setSellModeEnabled(false)
  setSellModeActive(false)
  resetBuylistQuotes()
  resetBuylistFetcher()
})

describe('setSellModeEnabled', () => {
  test('follows the effective value the server reported', () => {
    setSellModeEnabled(true)
    expect(sellModeEnabled()).toBe(true)

    setSellModeEnabled(false)
    expect(sellModeEnabled()).toBe(false)
  })

  test('turning the server capability off also turns the user’s mode and quotes off', async () => {
    setSellModeEnabled(true)
    setSellModeActive(true)
    stubBuylistFetcher(1.25)
    await requestBuylistQuotes([{ set: 'c21', collectorNumber: '263', finish: 'nonfoil' }])
    expect(quoteFor('c21', '263', 'nonfoil')).toBeDefined()

    setSellModeEnabled(false)

    // `buylistFieldsFor` and `cartBuyer` gate on the *user's* signal alone, so
    // leaving it on would keep buylist prices and the cart export on the next
    // page mount with no control anywhere to switch them off.
    expect(sellModeActive()).toBe(false)
    expect(quoteFor('c21', '263', 'nonfoil')).toBeUndefined()
  })

  test('a re-affirmed answer never clears the mode or the quotes', async () => {
    setSellModeEnabled(true)
    setSellModeActive(true)
    stubBuylistFetcher(1.25)
    await requestBuylistQuotes([{ set: 'c21', collectorNumber: '263', finish: 'nonfoil' }])

    // Every Settings save re-asks the server, so an unchanged `true` arrives
    // here routinely — wiping quotes a mounted page is showing on each save
    // would be the bug the on→off *edge* condition exists to prevent.
    setSellModeEnabled(true)
    expect(sellModeActive()).toBe(true)
    expect(quoteFor('c21', '263', 'nonfoil')).toBeDefined()

    // And once the mode is off, a re-affirmed `false` is not an edge either.
    setSellModeEnabled(false)
    setSellModeActive(true)
    setSellModeEnabled(false)
    expect(sellModeActive()).toBe(true)
  })
})
