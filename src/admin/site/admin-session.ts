/**
 * The admin app's session store: what the server says before there is a
 * session, and whether the browser holds one. Created once at the app root;
 * read with `useContext(AdminSessionContext)`.
 */

import {
  createContext,
  createMemo,
  createSignal,
  type Accessor,
  type SourceAccessor,
} from 'solid-js'
import type { StatusResponse } from '../api/status'
import { keepingLast } from '../../ui/keeping-last'
import * as api from './api'

export type AdminSession = {
  /**
   * The server's pre-session status. Async; settled below the boot boundary.
   * `reloaded(session.status)` after a change that can move it. Only the first
   * load can fail (into the boot boundary): a failed re-ask keeps the last
   * status, so the signed-in shell stays up.
   */
  status: SourceAccessor<StatusResponse>
  /**
   * Whether the server offers sell mode, as the status last read said: false
   * until the first status of this page session. Plain state, never pending and
   * never failed, for the pricing store above the signed-in gate: the status is
   * re-asked after a save, and a page built during that flight must not wait
   * for it.
   */
  sellOffered: Accessor<boolean>
  /** Whether there is a session. Pends until the probe answers, unless a sign-in or sign-out has decided it. */
  signedIn: Accessor<boolean>
  /** Record a sign-in or sign-out. Takes a value only, not an updater. */
  setSignedIn: (next: boolean) => void
}

/**
 * The session store. The status request and the session probe start together:
 * with no account the probe simply answers `false`. A sign-in or sign-out is
 * kept apart from the probe and wins over it, because a successful sign-in is
 * itself the knowledge that a session exists, and a probe that answers late
 * must not undo it.
 */
export function createAdminSession(): AdminSession {
  const [sellOffered, setSellOffered] = createSignal(false)
  const status = createMemo(
    keepingLast(() =>
      api.status().then((answer) => {
        setSellOffered(answer.sellMode)
        return answer
      }),
    ),
  )
  const probed = createMemo(() => api.hasSession())
  const [decided, setDecided] = createSignal<boolean | undefined>(undefined)
  return {
    status,
    sellOffered,
    signedIn: (): boolean => decided() ?? probed(),
    setSignedIn: (next) => {
      setDecided(next)
    },
  }
}

export const AdminSessionContext = createContext<AdminSession>()
