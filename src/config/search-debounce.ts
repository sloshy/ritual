/**
 * The card-search autocomplete debounce: how long the add-card dialog waits
 * after a keystroke before firing an autocomplete request.
 *
 * {@link resolveSearchDebounceMs} resolves the effective value in precedence
 * order:
 *
 * 1. The `__ritualSearchDebounceMs__` global — the end-to-end test seam
 *    (`disableSearchDebounce` injects `0` so search assertions don't race a
 *    wall-clock timer). Read at call time and always wins, so a configured
 *    value can never re-arm the timer under test.
 * 2. The configured `searchDebounceMs` the caller passes (the editor settings
 *    pass the one in their app's config in force).
 * 3. {@link DEFAULT_SEARCH_DEBOUNCE_MS}.
 *
 * This module is browser-safe (no node imports) so both the SPAs and the
 * node-side config loader can share the default.
 */

/** Default debounce (ms) before an autocomplete request fires while typing. */
export const DEFAULT_SEARCH_DEBOUNCE_MS = 500

/**
 * Test-seam override for the debounce, set on the global object. Shared with
 * the e2e helper that injects it (`disableSearchDebounce`).
 */
export type SearchDebounceOverride = { __ritualSearchDebounceMs__?: number }

/**
 * The e2e override (`__ritualSearchDebounceMs__`), or undefined when none is
 * set. Other delays read it to honour the same test seam without adopting the
 * configured search debounce.
 */
export function searchDebounceOverride(): number | undefined {
  const override = (globalThis as typeof globalThis & SearchDebounceOverride)
    .__ritualSearchDebounceMs__
  return typeof override === 'number' && Number.isFinite(override) ? override : undefined
}

/** Resolve the effective autocomplete debounce from the configured one (see module doc for precedence). */
export function resolveSearchDebounceMs(configured: number | undefined): number {
  return searchDebounceOverride() ?? configured ?? DEFAULT_SEARCH_DEBOUNCE_MS
}
