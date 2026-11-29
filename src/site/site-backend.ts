import { createContext, createMemo, createSignal, type Accessor } from 'solid-js'
import {
  isApiActive,
  normalizeApiBase,
  shouldDegrade,
  STATIC_CONNECTION,
  type ApiBase,
  type DataConnection,
} from '../list-view/api-base'

/**
 * The public site's backend: where its data, search and price requests go.
 * `base`, and `active` and `connection` with it, pend until the origin's
 * `index.json` has answered.
 */
export type SiteBackend = {
  /** The API base in force. */
  base: Accessor<ApiBase>
  /** True while a live backend (same-origin or remote) answers requests. */
  active: Accessor<boolean>
  /** True once a configured remote backend proved unreachable and the app fell back to its baked data. */
  degraded: Accessor<boolean>
  /**
   * `base()` with its failure report bound, for fetch helpers. Read it before
   * the first `await`: a degrade changes it, which re-runs the memo that read it.
   */
  connection: Accessor<DataConnection>
}

/**
 * The backend store. The base is derived from `configured` (the origin index's
 * `apiBaseUrl`; absent means static); nothing writes it. Degrading is one-way
 * for the page's life: a request through a remote base that fails reports it,
 * and the base falls back to `null` (static) for every reader at once, and
 * `onDegrade` is called, once. Reloading the page retries the live backend.
 */
export function createSiteBackend(
  configured: Accessor<string | undefined>,
  onDegrade: () => void = () => {},
): SiteBackend {
  const [degraded, setDegraded] = createSignal(false)
  // Plain state beside the signal: whether `onDegrade` has been called.
  let degradeReported = false
  const base = createMemo<ApiBase>(() => (degraded() ? null : normalizeApiBase(configured())))
  // Bound to the base the request used, so a failure of a request that started
  // before a degrade is judged against the base it went to.
  const report = (from: ApiBase, error: unknown): void => {
    if (!shouldDegrade(from, error) || degradeReported) return
    degradeReported = true
    setDegraded(true)
    onDegrade()
  }
  // The report reads the connection's own base: `solid/reactivity` refuses a
  // local bound once and read later by the returned function.
  const connection = createMemo<DataConnection>(() => {
    const value: DataConnection = {
      base: base(),
      reportFailure: (error) => report(value.base, error),
    }
    return value
  })
  return { base, active: () => isApiActive(base()), degraded, connection }
}

/** No backend: a static site's, and the one the admin gives the shared list pages. */
export const STATIC_BACKEND: SiteBackend = Object.freeze({
  base: () => null,
  active: () => isApiActive(null),
  degraded: () => false,
  connection: () => STATIC_CONNECTION,
})

/** The site's backend store, provided at the public site's root (and statically by the admin). */
export const SiteBackendContext = createContext<SiteBackend>()
