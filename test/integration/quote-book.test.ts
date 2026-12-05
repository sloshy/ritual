import { expect, test } from 'bun:test'
import path from 'node:path'
import type { QuoteBookProbe } from '../fixtures/quote-book-probe'

const D1 = 'dsk:1:nonfoil'
const D2 = 'dsk:2:nonfoil'
const D9 = 'dsk:9:nonfoil'

/** How the probe process ended. */
type ProbeExit = { exitCode: number; stderr: string }

/**
 * The pricing store's quote book against Solid's client reactive core: each
 * surface's demand asks for what the book does not answer, its continuation
 * folds the answer in, and `absorb` and `invalidate` write the book directly.
 * Under `bun test` `solid-js` resolves to its server build, where effects and
 * deferred computations do not run, so the probe runs in its own Bun process
 * with the `browser` condition.
 */
test('the quote book asks each demand’s missing printings once, and folds what lands', async () => {
  const probePath = path.join(import.meta.dir, '../fixtures/quote-book-probe.ts')
  const proc = Bun.spawn([process.execPath, '--conditions=browser', probePath], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  // A probe that crashed says why here, rather than as a JSON parse error.
  expect<ProbeExit>({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' })
  const probe = JSON.parse(out) as QuoteBookProbe
  expect(probe).toEqual({
    nothingWanted: { calls: 0, loading: false },
    // One request per printing, loading from the ask until the answer lands.
    oneDemand: { asked: [[D1, D2]], loadingOut: true, loadingAfter: false, priceBuy: 2 },
    // Nothing is shared in flight: the picker asks for a printing the page is
    // already asking for. Its landing first neither aborts nor restarts the
    // page's request, the page's landing keeps the picker's quote, and a later
    // demand for an answered printing asks nothing.
    twoDemands: {
      asked: [
        [D1, D2],
        [D2, D9],
      ],
      firstAbortedBySecond: false,
      callsAfterSecondLanded: 2,
      firstLoadingAfterSecondLanded: true,
      bothLoadingAfter: [false, false],
      quotedAfter: [3, 3, 3],
      callsForAnswered: 0,
    },
    // A failure ends the flight on a value with the reason recorded; the next
    // change asks the failed printing again, and its success clears the reason.
    failure: {
      error: { messageKey: 'site.sell.quotesHttpFailed', messageParams: { status: 503 } },
      loading: false,
      retried: [D1, D2],
      errorAfterRetry: null,
    },
    // An answer the fold cannot read is a failure too, not a rejected request.
    malformed: { errorKey: 'site.sell.quotesFailed', loading: false },
    supersede: {
      // A printing the request does not cover aborts it; one request asks for
      // everything, and the aborted one records no failure.
      grown: { firstAborted: true, asked: [[D1], [D1, D2]], errorAfterSettle: null },
      // A list that only shrank keeps the request that covers it.
      shrunk: { aborted: false, calls: 2, loading: false, priceBuy: 5 },
      // Nothing wanted any more cancels the request, quietly.
      emptied: { aborted: true, loading: false, error: null },
    },
    // A baked quote answers without a request, and clears a failure's reason.
    absorb: {
      priceBuy: 7,
      calls: 0,
      errorBeforeAbsorb: {
        messageKey: 'site.sell.quotesFailed',
        messageParams: { detail: 'network down' },
      },
      errorAfterAbsorb: null,
    },
    // The feed refresh drops every quote at once and the mounted demand asks
    // again for all of it; the request out before the refresh is aborted, its
    // answer, should it still arrive, does not reach the new book, and the new
    // request's answer does.
    invalidate: {
      droppedAtOnce: true,
      askedByCall: [[D1], [D2], [D1, D2]],
      oldAborted: true,
      staleAnswerIgnored: true,
      requotedAfter: true,
    },
    // A refresh after a failure asks the same printing again, and the demand
    // is loading for that flight although its printings did not change.
    retryAfterInvalidate: {
      loadingAfterFailure: false,
      loadingAfterInvalidate: true,
      newCalls: 1,
      loadingAfterAnswer: false,
      priceBuy: 10,
    },
    // A new transport aborts the request out and asks again through it.
    transportSwap: {
      firstAborted: true,
      callsOnNewTransport: 1,
      loadingAfterWrite: true,
      loadingAfterFlush: true,
      loadingAfterAnswer: false,
    },
    // A demand that wants nothing is never loading, whatever moves.
    idle: { loadingSeen: [false, false, false, false, false, false], calls: 0 },
    // No backend, no request; one arriving asks.
    transportArrives: {
      before: { calls: 0, loading: false },
      after: { calls: 1, loading: true },
    },
    // Unmounting a surface during its flight aborts its request. A transport
    // that answers anyway still has its answer folded: it is the current
    // feed's data.
    dispose: { aborted: true, lateAnswerFolded: true },
  })
})
