/**
 * A lock file between Ritual processes: created exclusively, holding who has it,
 * and broken when its holder is provably gone. What each lock guards, and every
 * message about it, belong to its caller (`cache/lock.ts`, `save/lock.ts`).
 */

import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { hasErrorCode } from './errno'
import type { FileSystemClient } from './interfaces'

/**
 * The JSON payload written into a lock file by its holder: a machine contract
 * another Ritual process reads back, so its bytes never depend on the UI
 * language: numbers, the host name, and `operation` as the caller passed it.
 */
export interface FileLockInfo {
  pid: number
  hostname: string
  createdAt: number
  /** What the holder is doing, as its caller worded it, e.g. "bulk card preload". */
  operation: string
  /**
   * The holding process's own mark. A container restarts under the same host
   * name and process id, so the id alone would read a dead holder as alive.
   */
  instance?: string
}

/** Why a lock file could not be read as a {@link FileLockInfo}. */
export type FileLockProblem =
  'invalidJson' | 'notObject' | 'pid' | 'hostname' | 'createdAt' | 'operation'

/** Why a lock was broken: it could not be read, or its holder is gone or far too old. */
export type FileLockStaleReason = { problem: FileLockProblem } | { holder: FileLockInfo }

/** A held lock; call {@link FileLockHandle.release} when the work finishes. */
export interface FileLockHandle {
  release(): Promise<void>
}

export type FileLockOptions = {
  lockPath: string
  operation: string
  /** How long to wait for the lock before failing. */
  timeoutMs: number
  pollIntervalMs: number
  /** Age past which a lock is considered stale even when liveness is unknowable. */
  staleMaxAgeMs: number
  /**
   * How long a lock from another host may be waited for before it is broken. Timed
   * here, not from its `createdAt`: the hosts' clocks need not agree.
   */
  foreignStaleMaxAgeMs?: number
  /** Record {@link FileLockInfo.instance}. */
  markInstance?: boolean
  isPidAlive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
  /** Told once per lock broken. */
  onBreak: (reason: FileLockStaleReason) => void
  /** Told once, when the lock is held and the wait begins. */
  onWait: (holder: FileLockInfo) => void
  /** The error to throw when the wait expires. */
  timeoutError: (holder: FileLockInfo) => Error
}

const INSTANCE = randomUUID()

/** Parse a lock file's contents, or say what is wrong with them. */
export function parseFileLockInfo(raw: string): FileLockInfo | FileLockProblem {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return 'invalidJson'
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return 'notObject'
  const { pid, hostname, createdAt, operation, instance } = json as Record<string, unknown>
  if (typeof pid !== 'number') return 'pid'
  if (typeof hostname !== 'string') return 'hostname'
  if (typeof createdAt !== 'number') return 'createdAt'
  if (typeof operation !== 'string') return 'operation'
  return {
    pid,
    hostname,
    createdAt,
    operation,
    ...(typeof instance === 'string' ? { instance } : {}),
  }
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM means the process exists but belongs to another user.
    return hasErrorCode(e, 'EPERM')
  }
}

/** How long a malformed lock must stay as it is before it is broken. */
const MALFORMED_GRACE_MS = 1000

/**
 * Decide whether an existing lock can be broken: its holder process is dead
 * (same-host locks), or it exceeds the stale age bound.
 */
function isLockStale(
  info: FileLockInfo,
  isPidAlive: (pid: number) => boolean,
  staleMaxAgeMs: number,
): boolean {
  if (info.hostname === os.hostname()) {
    if (!isPidAlive(info.pid)) return true
    const wasThisPid = info.pid === process.pid && info.instance !== undefined
    if (wasThisPid && info.instance !== INSTANCE) return true
  }
  return Date.now() - info.createdAt > staleMaxAgeMs
}

/**
 * Take the lock, waiting up to `timeoutMs` for its holder and breaking a lock
 * whose holder is provably dead. Acquisitions must not nest within a process.
 */
export async function acquireFileLock(
  fs: FileSystemClient,
  options: FileLockOptions,
): Promise<FileLockHandle> {
  const { lockPath, timeoutMs, pollIntervalMs } = options
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms))

  await fs.mkdir(path.dirname(lockPath), { recursive: true })

  const deadline = Date.now() + timeoutMs
  let announcedWait = false
  // A malformed lock may be one being written right now (the exclusive create
  // and the write are two steps), so it is broken only when it still reads the
  // same after a grace period, however short the poll.
  let malformedSeen: string | null = null
  let malformedFor = 0
  let foreignSeen: string | null = null
  let foreignSince = 0

  while (true) {
    const info: FileLockInfo = {
      pid: process.pid,
      hostname: os.hostname(),
      createdAt: Date.now(),
      operation: options.operation,
      ...(options.markInstance === true ? { instance: INSTANCE } : {}),
    }
    const own = JSON.stringify(info, null, 2)
    const result = await fs.writeFileExclusive(lockPath, own)
    if (result === 'created') {
      // Another host may have outwaited this lock, and the one there now is its own.
      return {
        release: async () => {
          const now = await fs.readFile(lockPath, 'utf-8').catch(() => own)
          if (now === own) await fs.unlink(lockPath)
        },
      }
    }

    let raw: string
    try {
      raw = await fs.readFile(lockPath, 'utf-8')
    } catch (e) {
      // The holder released between our create attempt and read — retry now.
      // Only that narrow race is retried; any other read failure (permissions,
      // I/O) would otherwise spin here forever without honoring the deadline.
      if (hasErrorCode(e, 'ENOENT')) continue
      throw e
    }
    const parsed = parseFileLockInfo(raw)
    if (typeof parsed === 'string') {
      if (malformedSeen !== raw) malformedFor = 0
      malformedSeen = raw
      if (malformedFor < MALFORMED_GRACE_MS) {
        malformedFor += pollIntervalMs
        await sleep(pollIntervalMs)
        continue
      }
    }
    malformedSeen = null
    if (foreignSeen !== raw) foreignSince = Date.now()
    foreignSeen = raw
    const foreignMaxAge =
      typeof parsed !== 'string' && parsed.hostname !== os.hostname()
        ? options.foreignStaleMaxAgeMs
        : undefined

    if (
      typeof parsed === 'string' ||
      (foreignMaxAge === undefined
        ? isLockStale(parsed, isPidAlive, options.staleMaxAgeMs)
        : Date.now() - foreignSince >= foreignMaxAge)
    ) {
      if (await breakLock(fs, lockPath, raw)) {
        options.onBreak(typeof parsed === 'string' ? { problem: parsed } : { holder: parsed })
      }
      continue
    }

    if (Date.now() >= deadline) throw options.timeoutError(parsed)
    if (!announcedWait) {
      announcedWait = true
      options.onWait(parsed)
    }
    await sleep(pollIntervalMs)
  }
}

/**
 * Remove the stale lock that read as `raw`. Two waiters can judge one lock
 * stale, and the slower must not delete the lock the faster has since taken: the
 * file is moved aside first, and put back when it is not the one judged.
 */
async function breakLock(fs: FileSystemClient, lockPath: string, raw: string): Promise<boolean> {
  const aside = `${lockPath}.${randomUUID().slice(0, 8)}.stale`
  try {
    await fs.rename(lockPath, aside)
  } catch (e) {
    if (hasErrorCode(e, 'ENOENT')) return false
    throw e
  }
  if ((await fs.readFile(aside, 'utf-8')) !== raw) {
    await fs.rename(aside, lockPath)
    return false
  }
  await fs.unlink(aside)
  return true
}
