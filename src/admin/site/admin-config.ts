/**
 * The admin app's one source for the saved ritual config (`GET /api/config`).
 * Created once at the app root; read with `useContext(AdminConfigContext)`.
 * `/api/config` needs a session, so the source follows `signedIn`: it loads on
 * sign-in and is `undefined` while signed out. The signed-in shell mounts only
 * once it has a value. The stores read {@link AdminConfig.lastRead} (plain
 * state written by the load's continuation) and what derives from it, never
 * the source, which is re-asked on every navigation while pages are being
 * built.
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
import { keepingLast } from '../../ui/keeping-last'
import { resolveSiteStores } from '../../pricing/price-source'
import {
  DEFAULT_PRICE_VIEW,
  priceViewConfigOf,
  samePriceViewConfig,
  type PriceViewConfig,
} from '../../list-view/price-view'
import * as api from './api'

export type AdminConfig = {
  /** The source itself: `undefined` while signed out. The shell's gate, and what an action reloads with `yield reloaded(admin.source)`. */
  source: SourceAccessor<RitualConfig | undefined>
  /**
   * The saved config as last read, kept across a sign-out; `undefined` until
   * the first read of this page session. It takes the answer of the read asked
   * last, as the source does, so a slow earlier read never puts an older config
   * back; a read that fails leaves it as it was. Plain state, never pending and
   * never failed: the one copy of the config, for the stores that read it (the
   * editor settings, and through the two below the i18n and pricing stores).
   */
  lastRead: Accessor<RitualConfig | undefined>
  /**
   * The `uiLocale` of the config as last read: `undefined` until the first
   * read of this page session, or when the config read has no `uiLocale`. For
   * the i18n store above the signed-in gate.
   */
  configuredLocale: Accessor<string | undefined>
  /**
   * The price stores of the config as last read (`resolveSiteStores` over its
   * `priceSources` and `defaultPriceSource`); the shipped defaults until the
   * first read of this page session. For the pricing store above the
   * signed-in gate.
   */
  priceConfig: Accessor<PriceViewConfig>
  /** Re-read `/api/config`. Quiet. */
  reload: () => void
}

/** `signedIn`: whether there is a session (`/api/config` requires one). */
export function createAdminConfig(signedIn: Accessor<boolean>): AdminConfig {
  const [lastRead, setLastRead] = createSignal<RitualConfig | undefined>(undefined)
  const configuredLocale = createMemo(() => lastRead()?.uiLocale)
  const priceConfig = createMemo<PriceViewConfig>(
    () => {
      const config = lastRead()
      return config === undefined
        ? DEFAULT_PRICE_VIEW
        : priceViewConfigOf(resolveSiteStores(config.priceSources, config.defaultPriceSource))
    },
    { equals: samePriceViewConfig },
  )
  // Re-asked on every navigation, so a failed re-ask keeps the config on
  // screen; only the first load after signing in fails.
  //
  // `asked` counts the reads. Two can be out at once (a navigation made while
  // a Settings save is out, then the save's re-read), and `lastRead` takes an
  // answer only from the newest, the one the memo keeps too, so a slow earlier
  // read cannot put an older config back over a later one.
  let asked = 0
  const load = keepingLast(() => {
    const mine = ++asked
    return api.config().then((config) => {
      if (mine === asked) setLastRead(config)
      return config
    })
  })
  const loaded = createMemo((prev: RitualConfig | undefined) =>
    signedIn() ? load(prev) : undefined,
  )
  return {
    source: loaded,
    lastRead,
    configuredLocale,
    priceConfig,
    reload: () => void refresh(loaded),
  }
}

export const AdminConfigContext = createContext<AdminConfig>()
