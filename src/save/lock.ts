/** The workspace's save lock: one Ritual process puts a save's files in place at a time. */

import path from 'node:path'
import { t } from '../i18n/t'
import { syncDuration, syncMessage, SyncMessageError } from '../sync/message'
import { acquireFileLock } from '../util/file-lock'
import { createDefaultFileSystemClient } from '../util/interfaces'
import { getLogger } from '../util/logger'
import { journalDir } from './journal'

const LOCK_FILE = 'lock'
// A commit takes milliseconds, so a longer wait means a holder that hangs.
const TIMEOUT_MS = 90_000
const STALE_MAX_AGE_MS = 10 * 60_000
// A container that was replaced leaves a lock whose process nobody can ask after:
// well under the timeout, so the next command takes it over instead of failing.
const FOREIGN_STALE_MS = 60_000
const POLL_INTERVAL_MS = 25

/** Run `fn` holding the save lock. Must not nest. */
export async function withSaveLock<T>(fn: () => Promise<T>): Promise<T> {
  const lock = await acquireFileLock(createDefaultFileSystemClient(), {
    lockPath: path.join(journalDir(), LOCK_FILE),
    operation: 'save',
    markInstance: true,
    timeoutMs: TIMEOUT_MS,
    pollIntervalMs: POLL_INTERVAL_MS,
    staleMaxAgeMs: STALE_MAX_AGE_MS,
    foreignStaleMaxAgeMs: FOREIGN_STALE_MS,
    onBreak: () => {
      getLogger().warn(t('cli.save.breakingStaleLock'))
    },
    // Another save is almost always over within a poll or two: nothing to say.
    onWait: () => {},
    timeoutError: ({ pid, hostname }) =>
      new SyncMessageError(
        syncMessage('domain.list.save.lockTimedOut', {
          timeout: syncDuration(TIMEOUT_MS),
          pid: String(pid),
          hostname,
        }),
      ),
  })
  try {
    return await fn()
  } finally {
    // The work's own outcome stands whatever happens to the lock file: a save that
    // was committed must not be reported as failed over it.
    await lock.release().catch(() => lock.release().catch(() => undefined))
  }
}
