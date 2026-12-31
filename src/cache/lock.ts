import path from 'node:path'
import type { FileSystemClient } from '../util/interfaces'
import { getCacheDir } from './file-cache'
import { getCacheLockTimeoutSeconds } from '../config/ritual-config'
import {
  acquireFileLock,
  parseFileLockInfo,
  type FileLockHandle,
  type FileLockInfo,
  type FileLockProblem,
} from '../util/file-lock'
import { getLogger } from '../util/logger'
import { formatDuration } from '../util/duration'
import { t } from '../i18n/t'
import { syncDuration, syncMessage, SyncMessageError, syncRef } from '../sync/message'

export const CACHE_LOCK_FILENAME = '.ritual-cache-lock'

export type CacheLockInfo = FileLockInfo

/** A held cache lock; release it when the write finishes. */
export type CacheLockHandle = FileLockHandle

/** Injectable knobs for {@link acquireCacheLock}; production callers use the defaults. */
export type CacheLockOptions = {
  /** How long to wait for the lock before failing. Defaults to the configured `cacheLockTimeoutSeconds`. */
  timeoutMs?: number
  /** Directory holding the lock file. Defaults to the cache dir. */
  lockDir?: string
  pollIntervalMs?: number
  /** Age past which a lock is considered stale even when liveness is unknowable. */
  staleMaxAgeMs?: number
  isPidAlive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
}

/**
 * Thrown when the lock is still held by a live process after the wait timeout.
 *
 * A {@link SyncMessageError}: a refresh that times out may be running for the
 * admin API or MCP (`POST /api/cache/refresh`, a collection-sync push's cache
 * check), which answer in English plus the key, and the CLI prints it in its
 * own language — so the message travels unrendered, its timeout a duration
 * param rendered in whichever locale reads it.
 */
export class CacheLockTimeoutError extends SyncMessageError {
  constructor(
    readonly holder: CacheLockInfo | null,
    timeoutMs: number,
  ) {
    super(
      syncMessage('domain.cache.lockTimedOut', {
        timeout: syncDuration(timeoutMs),
        holder: holder
          ? syncRef('domain.cache.lockHolder', {
              operation: holder.operation,
              pid: holder.pid,
              hostname: holder.hostname,
            })
          : syncRef('domain.cache.lockHolderUnknown'),
      }),
    )
    this.name = 'CacheLockTimeoutError'
  }
}

const DEFAULT_POLL_INTERVAL_MS = 1000
// Fallback staleness bound for locks whose holder liveness cannot be checked
// (other host, or a recycled pid). Far longer than any real cache refresh.
const DEFAULT_STALE_MAX_AGE_MS = 60 * 60 * 1000

/** What is wrong with a lock file, worded in the UI language for the log. */
function problemText(problem: FileLockProblem): string {
  switch (problem) {
    case 'invalidJson':
      return t('cli.cacheLock.invalidJson')
    case 'notObject':
      return t('cli.cacheLock.notObject')
    default:
      return t('cli.cacheLock.missingField', { field: problem })
  }
}

/**
 * Parse the contents of a cache lock file. Returns an error string, worded in
 * the UI language, when the payload is malformed (a malformed lock is treated
 * as stale by the acquirer, which logs the reason).
 */
export function parseCacheLockInfo(raw: string): CacheLockInfo | string {
  const parsed = parseFileLockInfo(raw)
  return typeof parsed === 'string' ? problemText(parsed) : parsed
}

/**
 * Acquire the exclusive cache-write lock (`.ritual-cache-lock` in the cache
 * dir). Cache-refreshing operations take this lock so concurrent processes
 * (CLI commands, the cache server, the admin server) never interleave writes.
 *
 * When the lock is already held, waits up to the configured timeout
 * (`cacheLockTimeoutSeconds`, default 5 minutes), breaking locks whose holder
 * is provably dead. Throws {@link CacheLockTimeoutError} when the wait expires.
 */
export async function acquireCacheLock(
  fs: FileSystemClient,
  operation: string,
  options: CacheLockOptions = {},
): Promise<CacheLockHandle> {
  const timeoutMs = options.timeoutMs ?? getCacheLockTimeoutSeconds() * 1000
  return acquireFileLock(fs, {
    lockPath: path.join(options.lockDir ?? getCacheDir(), CACHE_LOCK_FILENAME),
    operation,
    timeoutMs,
    pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    staleMaxAgeMs: options.staleMaxAgeMs ?? DEFAULT_STALE_MAX_AGE_MS,
    isPidAlive: options.isPidAlive,
    sleep: options.sleep,
    onBreak: (stale) => {
      const reason =
        'problem' in stale
          ? problemText(stale.problem)
          : t('cli.cacheLock.holderGone', { pid: stale.holder.pid })
      getLogger().warn(t('cli.cacheLock.breakingStale', { reason }))
    },
    onWait: ({ operation: holding, pid }) => {
      getLogger().info(
        t('cli.cacheLock.waiting', {
          operation: holding,
          pid,
          timeout: formatDuration(timeoutMs),
        }),
      )
    },
    timeoutError: (holder) => new CacheLockTimeoutError(holder, timeoutMs),
  })
}

/**
 * Run `fn` while holding the cache-write lock, always releasing it afterwards
 * (including when `fn` throws). Lock acquisitions must not nest within a
 * process — cache-refresh entry points take the lock, their internals do not.
 */
export async function withCacheLock<T>(
  fs: FileSystemClient,
  operation: string,
  fn: () => Promise<T>,
  options?: CacheLockOptions,
): Promise<T> {
  const lock = await acquireCacheLock(fs, operation, options)
  try {
    return await fn()
  } finally {
    await lock.release()
  }
}
