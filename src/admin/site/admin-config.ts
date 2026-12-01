/**
 * The admin app's one source for the saved ritual config (`GET /api/config`).
 * Created once at the app root; read with `useContext(AdminConfigContext)`.
 * `/api/config` needs a session, so the source follows `signedIn`: it loads on
 * sign-in and is `undefined` while signed out. The signed-in shell mounts only
 * once it has a value, so below the shell `config()` never pends.
 */

import {
  createContext,
  createMemo,
  createSignal,
  refresh,
  type Accessor,
  type SourceAccessor,
} from 'solid-js'
import type { RitualConfig } from '../../config/ritual-config'
import { t } from '../../i18n/t'
import { keepingLast } from '../../ui/keeping-last'
import * as api from './api'

export type AdminConfig = {
  /** The saved ritual config. Read only under the signed-in shell; pending until `/api/config` answers. */
  config: Accessor<RitualConfig>
  /** The source itself: `undefined` while signed out. The shell's gate, and what an action reloads with `yield reloaded(admin.source)`. */
  source: SourceAccessor<RitualConfig | undefined>
  /**
   * The `uiLocale` of the config as last read, kept across a sign-out:
   * `undefined` until the first read of this page session, or when the config
   * read has no `uiLocale`. Plain state, never
   * pending and never failed, for the i18n store above the signed-in gate.
   */
  configuredLocale: Accessor<string | undefined>
  /** Re-read `/api/config`. Quiet. */
  reload: () => void
}

/** `signedIn`: whether there is a session (`/api/config` requires one). */
export function createAdminConfig(signedIn: Accessor<boolean>): AdminConfig {
  const [configuredLocale, setConfiguredLocale] = createSignal<string | undefined>(undefined)
  // Re-asked on every navigation, so a failed re-ask keeps the config on
  // screen; only the first load after signing in fails.
  const load = keepingLast(() =>
    api.config().then((config) => {
      setConfiguredLocale(config.uiLocale)
      return config
    }),
  )
  const loaded = createMemo((prev: RitualConfig | undefined) =>
    signedIn() ? load(prev) : undefined,
  )
  const config = (): RitualConfig => {
    const value = loaded()
    if (value === undefined) throw new Error(t('admin.app.configBeforeShell'))
    return value
  }
  return {
    config,
    source: loaded,
    configuredLocale,
    reload: () => void refresh(loaded),
  }
}

export const AdminConfigContext = createContext<AdminConfig>()
