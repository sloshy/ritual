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
 *   script. To see its findings, collect a report run of the suite
 *   (`RITUAL_E2E_DIAGNOSTICS=report bun run test:e2e`, then
 *   `bun run scripts/e2e-diagnostics.ts --top 20`).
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
  /** Set by the page, so typed as what a page could put there: anything. */
  var __ritualSolidAttribution__: unknown
}

/** The global a page sets; `test/e2e/helpers/solid-diagnostics.ts` names the same one. */
export const ATTRIBUTION_FLAG = '__ritualSolidAttribution__'

/** The tag of a forwarded structured-channel finding; the fixture matches it. */
export const STRUCTURED_DIAGNOSTIC_TAG = '[ritual:solid-structured]'

/** The page's request, or undefined when it made none (or set something that is not one). */
function readRequest(): SolidAttributionRequest | undefined {
  const raw: unknown = globalThis.__ritualSolidAttribution__
  if (typeof raw !== 'object' || raw === null) return undefined
  return { structured: (raw as Record<string, unknown>).structured === true }
}

/**
 * Whether this is a development bundle. The builds replace
 * `process.env.NODE_ENV` with a literal, and in a browser there is no
 * `process` at all — so `typeof process` would read as "no" in every bundle,
 * the development one included. The `try` is what keeps an unbundled load
 * (no `process`, nothing replaced) from throwing instead.
 */
function isDevelopmentBuild(): boolean {
  try {
    return process.env.NODE_ENV === 'development'
  } catch {
    return false
  }
}

function enableRequestedAttribution(): void {
  if (!isDevelopmentBuild()) return
  const request = readRequest()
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
