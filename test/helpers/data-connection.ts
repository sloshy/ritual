/**
 * A `DataConnection` for fetcher tests: a fixed base, and the failures the
 * fetcher reported, recorded in order.
 */

import type { ApiBase, DataConnection } from '../../src/list-view/api-base'

/** What a recording connection was told failed. */
export type ConnectionFailures = { failures: unknown[] }

export type RecordingConnection = DataConnection & ConnectionFailures

/** A connection to `base` that records every reported failure. */
export function recordingConnection(base: ApiBase): RecordingConnection {
  const failures: unknown[] = []
  return { base, failures, reportFailure: (error) => failures.push(error) }
}
