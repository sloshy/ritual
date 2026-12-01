import { expect, test } from 'bun:test'
import path from 'node:path'
import type { CardStoreProbe } from '../fixtures/card-store-probe'

/**
 * The editors' card stores against Solid's client reactive core. Under
 * `bun test` `solid-js` resolves to its server build, which has no store
 * proxies (a merge there writes into the held object itself), so the probe
 * runs in its own Bun process with the `browser` condition.
 */
test('a re-fetched card merges into its slot and leaves every handed-in object alone', async () => {
  const probePath = path.join(import.meta.dir, '../fixtures/card-store-probe.ts')
  const proc = Bun.spawn([process.execPath, '--conditions=browser', probePath], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
  expect(exitCode).toBe(0)
  const probe = JSON.parse(out) as CardStoreProbe
  expect(probe).toEqual({
    merge: {
      sameSlot: true,
      price: '9.99',
      // Neither the loaded object nor the incoming one is written to.
      loadedPrice: '1.00',
      incomingPrice: '9.99',
      // The price's reader re-ran once; the name's did not.
      priceRuns: 2,
      nameRuns: 1,
    },
    replace: { sameSlot: false, set: 'm10' },
    oneObjectTwoKeys: true,
    // Each slot shows its own latest write: the later arrival reaches the
    // `set:cn@lang` reader.
    twoSlots: { afterAdd: { lang: '2', plain: '2' }, afterLater: { lang: '3' }, langRuns: 3 },
  })
})
