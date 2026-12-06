import type { JSX } from '@solidjs/web'
import { useContext, type ParentProps } from 'solid-js'
import { CardSelectionContext, createSelectionStore } from '../../list-view/useCardSelection'
import { createSessionCache, SessionCacheContext } from '../../list-view/session-cache'
import { createI18n, I18nContext } from '../../ui/i18n'
import { availableLocales } from './admin-locales'
import { createPromptHost, PromptHostContext } from '../../ui/prompt-host'
import { MOVE_PROMPT } from '../../list-view/move-prompt'
import { PRINTING_PROMPT } from '../../list-view/printing-prompt'
import { EDITOR_SHELL_PROMPTS } from '../../editor/shell-prompts'
import { CARD_ART_PROMPT } from './card-art-prompt'
import { AdminSessionContext, createAdminSession } from './admin-session'
import { AdminConfigContext, createAdminConfig } from './admin-config'
import { SiteBackendContext, STATIC_BACKEND } from '../../site/site-backend'
import { ListShareContext } from '../../site/list-shares'
import { adminListShareSource } from './share-source'
import { createSiteSession, SiteSessionContext } from '../../site/site-session'
import { createTradeBoard, TradeBoardContext } from '../../site/trade-store'
import { createPricing, PricingContext } from '../../list-view/pricing'
import { adminBuylistFetcher } from './editor-backend'
import { createEditorSettings, EditorSettingsContext } from '../../editor/editor-settings'
import { createListWrites, ListWritesContext } from './list-writes'

/**
 * The admin app's root stores, created once and provided to the whole app. The
 * session cache is here because the admin editors mount the shared list pages,
 * which overlay and seed it.
 *
 * The i18n store wraps everything: `useT()` reads its locale on every call, so
 * a language switch re-renders every translated string in one pass. Its config
 * is known from the start (the configured `uiLocale` joins it when
 * `/api/config` is first read), so the sign-in screen, which mounts long before
 * that, already speaks the remembered language.
 *
 * The prompt host offers the dialogs this app renders: `App` mounts the move,
 * printing and custom-art dialogs, and each editor shell the tags and
 * categories dialogs.
 *
 * The selection store holds the cards selected across the admin's list pages.
 *
 * The session store answers whether there is a session, and the admin config
 * follows it: the config loads on sign-in, and the signed-in shell is built
 * once it has.
 *
 * The pricing store sits here, above the signed-in gate, so sell mode and a
 * store picked in the header outlive a sign-out. It is handed plain state the
 * status and config loads write (`sellOffered`, and `priceConfig` over the
 * config as last read), never the sources themselves: both are re-asked while
 * pages are being built.
 */
export function AdminProviders(props: ParentProps): JSX.Element {
  const session = createAdminSession()
  const admin = createAdminConfig(session.signedIn)
  const i18n = createI18n({
    config: () => ({ configured: admin.configuredLocale(), available: availableLocales() }),
  })
  const prompts = createPromptHost([
    MOVE_PROMPT,
    PRINTING_PROMPT,
    ...EDITOR_SHELL_PROMPTS,
    CARD_ART_PROMPT,
  ])
  const selection = createSelectionStore()
  const sessionCache = createSessionCache()
  // The shared list pages read the public site's session; the admin never fills it.
  const siteSession = createSiteSession({ lists: () => [] })
  const tradeBoard = createTradeBoard(prompts)
  // The admin follows no shared links: nothing applies a link's session to the store.
  const { pricing } = createPricing({
    config: admin.priceConfig,
    sellOffered: session.sellOffered,
    // The admin always has its own API behind it.
    transport: () => adminBuylistFetcher,
    quoteSource: 'live',
  })
  // The list views mounted now, for the header's bulk actions.
  const listWrites = createListWrites()
  return (
    <AdminSessionContext value={session}>
      <AdminConfigContext value={admin}>
        <I18nContext value={i18n}>
          <PromptHostContext value={prompts}>
            <CardSelectionContext value={selection}>
              <SessionCacheContext value={sessionCache}>
                {/* The admin's shared list pages have no public backend: they read it static. */}
                <SiteBackendContext value={STATIC_BACKEND}>
                  <ListShareContext value={adminListShareSource}>
                    <SiteSessionContext value={siteSession}>
                      {/* The shared list pages read the trade board at setup; the admin never offers trade. */}
                      <TradeBoardContext value={tradeBoard}>
                        <PricingContext value={pricing}>
                          <ListWritesContext value={listWrites}>{props.children}</ListWritesContext>
                        </PricingContext>
                      </TradeBoardContext>
                    </SiteSessionContext>
                  </ListShareContext>
                </SiteBackendContext>
              </SessionCacheContext>
            </CardSelectionContext>
          </PromptHostContext>
        </I18nContext>
      </AdminConfigContext>
    </AdminSessionContext>
  )
}

/**
 * The stores that need the saved config, created inside the signed-in gate:
 * the editor settings, over the config as last read (plain state written by
 * each `/api/config` read, so a navigation's re-read reaches them and nothing
 * built later waits on it). The admin's pricing store sits above the gate, in
 * {@link AdminProviders}, over the same plain state.
 */
export function AdminConfigProviders(props: ParentProps): JSX.Element {
  const admin = useContext(AdminConfigContext)
  const editorSettings = createEditorSettings(admin.lastRead)
  return <EditorSettingsContext value={editorSettings}>{props.children}</EditorSettingsContext>
}
