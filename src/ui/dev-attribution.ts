/**
 * Turns on Solid's attribution engine (`solid-js/attribution`) in a
 * development bundle when the page asks for it — the engine behind the
 * "why did this run", cost and responsiveness diagnostics (`EFFECT_RELAY_TEAR`,
 * `UNSTABLE_LIST_IDENTITY`, `SILENT_HOLD`, `HOT_SCOPE_*`, …), which stay silent
 * without it.
 *
 * Both app entries import this module first, so the engine is installed
 * before any of their reactive graph exists. It does nothing unless:
 *
 * - the bundle is a development build (`process.env.NODE_ENV`, which the
 *   from-source builds define as `"development"`), and
 * - the page set `globalThis.__ritualSolidAttribution__` before the bundle ran
 *   — the Playwright fixture (`test/e2e/helpers/test.ts`) does that with an init
 *   script. A developer running `serve --build` or `admin` by hand gets it by
 *   setting the flag in the console and reloading.
 *
 * Production bundles resolve `solid-js/attribution` to Solid's inert twin (the
 * same export conditions that pick the production runtime), so the static
 * import costs them a few hundred bytes and no engine.
 */
import { OBSERVE } from 'solid-js'
import { attribution } from 'solid-js/attribution'

/** What a page sets to ask a development bundle for the attribution engine. */
export type SolidAttributionRequest = {
  /**
   * Also forward the findings the engine reports on Solid's structured
   * channel only (`info` severity: below the console thresholds) as
   * `console.debug` lines tagged `STRUCTURED_DIAGNOSTIC_TAG`, for the e2e
   * report run to collect.
   */
  structured?: boolean
}

declare global {
  var __ritualSolidAttribution__: SolidAttributionRequest | undefined
}

/** The tag of a forwarded structured-channel finding; the fixture matches it. */
export const STRUCTURED_DIAGNOSTIC_TAG = '[ritual:solid-structured]'

function enableRequestedAttribution(): void {
  if (process.env.NODE_ENV !== 'development') return
  const request = globalThis.__ritualSolidAttribution__
  if (request === undefined) return
  // `log: false`: the default pretty-prints every re-run to the console, a
  // why-chain per run, which would bury the findings. Every threshold keeps
  // Solid's default.
  attribution.enable({ log: false })
  if (request.structured !== true || OBSERVE === undefined) return
  OBSERVE.diagnostics.subscribe((event) => {
    // Console-level findings already reach the console on their own.
    if (event.severity !== 'info') return
    let payload: string
    try {
      payload = JSON.stringify(event)
    } catch {
      payload = JSON.stringify({
        code: event.code,
        severity: event.severity,
        message: event.message,
      })
    }
    // i18n-exempt: machine-parsed channel to the e2e fixture, never shown to a person
    console.debug(STRUCTURED_DIAGNOSTIC_TAG, payload)
  })
}

enableRequestedAttribution()
