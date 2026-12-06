import type { JSX } from '@solidjs/web'
import { createMemo, useContext, type ParentProps } from 'solid-js'
import { CardSelectionContext, createSelectionStore } from '../list-view/useCardSelection'
import { inertNavigationGuard, NavigationGuardContext } from '../editor/navigation-guard'
import { createSessionCache, SessionCacheContext } from '../list-view/session-cache'
import { createI18n, I18nContext } from '../ui/i18n'
import { createPromptHost, PromptHostContext } from '../ui/prompt-host'
import { MOVE_PROMPT } from '../list-view/move-prompt'
import { PRINTING_PROMPT } from '../list-view/printing-prompt'
import { FIND_PRINTINGS_PROMPT } from '../list-view/find-printings'
import { EDITOR_SHELL_PROMPTS } from '../editor/shell-prompts'
import { KEEP_TRADE_PROMPT } from './keep-trade-prompt'
import { EditChromeProvider } from './editor/edit-chrome'
import { syncFaviconToTheme } from './useFavicon'
import { createThemeStore, ThemeContext } from './useTheme'
import { createSiteData, SiteDataContext } from './site-data'
import { localeFromHashQuery } from './site-index'
import { SiteBackendContext } from './site-backend'
import { createListShareCache, createPublicListShareSource, ListShareContext } from './list-shares'
import { createSiteSession, SiteSessionContext } from './site-session'
import { createTradeBoard, TradeBoardContext } from './trade-store'
import { apiUrl } from '../list-view/api-base'
import { createBuylistFetcher, type BuylistFetcher } from '../list-view/buylist-quotes'
import { samePriceViewConfig, type PriceViewConfig } from '../list-view/price-view'
import { createPricing, PricingContext } from '../list-view/pricing'
import { createEditorSettings, EditorSettingsContext } from '../editor/editor-settings'
import { cardNavMatchesList, type CardNavListId } from './card-nav'
import { linkSession, namesListView } from './list-view-url'
import {
  createSiteRouting,
  currentArrival,
  listRouteOf,
  SiteRoutingContext,
  ViewAddressContext,
  type Route,
} from './routing'

/**
 * The public site's root stores, created once and provided to the whole app,
 * and the favicon effect that follows the theme. None of their factories reads
 * the site's index at setup: the site data loads it, and the app that reads it
 * is constructed below `SiteBoot`.
 *
 * The prompt host offers the dialogs this app renders: `App` mounts the move,
 * printing, keep-trade and Find Other Printings dialogs, and each editor shell
 * the tags and categories dialogs.
 *
 * The i18n store wraps everything that renders, the theme store included:
 * `useT()` reads its locale on every call, so a language switch re-renders the
 * whole tree rather than only the components that happen to remount. It is
 * handed the locale config of the index the site boots with, plain state the
 * site data writes when that index loads, and the link's `?locale=`, read once.
 */
export function SiteProviders(props: ParentProps): JSX.Element {
  const theme = createThemeStore()
  syncFaviconToTheme(theme)
  const prompts = createPromptHost([
    MOVE_PROMPT,
    PRINTING_PROMPT,
    ...EDITOR_SHELL_PROMPTS,
    FIND_PRINTINGS_PROMPT,
    KEEP_TRADE_PROMPT,
  ])
  const selection = createSelectionStore()
  const sessionCache = createSessionCache()
  const tradeBoard = createTradeBoard(prompts)
  const site = createSiteData()
  const i18n = createI18n({
    config: site.bootLocales,
    query: localeFromHashQuery(window.location.hash),
  })
  const shares = createListShareCache(createPublicListShareSource(site.backend.connection))
  return (
    <SiteDataContext value={site}>
      <SiteBackendContext value={site.backend}>
        <I18nContext value={i18n}>
          <ThemeContext value={theme}>
            <PromptHostContext value={prompts}>
              <NavigationGuardContext value={inertNavigationGuard}>
                <CardSelectionContext value={selection}>
                  <SessionCacheContext value={sessionCache}>
                    <ListShareContext value={shares}>
                      <TradeBoardContext value={tradeBoard}>
                        <EditChromeProvider>{props.children}</EditChromeProvider>
                      </TradeBoardContext>
                    </ListShareContext>
                  </SessionCacheContext>
                </CardSelectionContext>
              </NavigationGuardContext>
            </PromptHostContext>
          </ThemeContext>
        </I18nContext>
      </SiteBackendContext>
    </SiteDataContext>
  )
}

/**
 * The stores that need the site's index, created inside the boot gate, where
 * it reads settled at setup. The site session names the index's lists; the
 * pricing store reads the index's price stores and sell offer, and quotes on
 * demand while a live backend answers; the editor settings read the index's
 * default language, search delay and category suggestions.
 *
 * The router is created here too, from one read of the address bar: its first
 * route, and the pricing store's first session state.
 */
export function SiteConfigProviders(props: ParentProps): JSX.Element {
  const site = useContext(SiteDataContext)
  const prompts = useContext(PromptHostContext)
  const session = createSiteSession({ lists: site.lists })
  // The index in force is settled below the gate and is written, never
  // re-asked, so these and the editor settings derive from it.
  const priceConfig = createMemo<PriceViewConfig>(
    () => ({ stores: site.index().priceSources, defaultSource: site.index().defaultPriceSource }),
    { equals: samePriceViewConfig },
  )
  // A quote transport only while a live backend answers; a degrade takes it away.
  const transport = createMemo<BuylistFetcher | null>(() =>
    site.backend.active()
      ? createBuylistFetcher({ url: apiUrl(site.backend.base(), 'api/buylist/quotes') })
      : null,
  )
  // The link the app opened with, read once: the router's first route and the
  // pricing store's first session state.
  const opened = currentArrival()
  const { pricing, applyUrlSession } = createPricing({
    config: priceConfig,
    sellOffered: site.sellMode,
    transport,
    quoteSource: 'baked',
    initial: linkSession(opened),
  })
  const routing = createSiteRouting(opened, {
    namesView: namesListView,
    // What a taken link asks of the session is written here, in the frame
    // that shows it.
    onLink: (arrival) => applyUrlSession(linkSession(arrival)),
    // A link opened another view: the dialogs close, and a card-nav target
    // aimed at a view that was not reached is dropped.
    onViewChange: (arrival) => {
      prompts.close(FIND_PRINTINGS_PROMPT)
      const target = session.cardNav.pending()
      if (target !== null && !cardNavMatchesList(target, routeList(arrival.route))) {
        session.cardNav.clear()
      }
    },
  })
  const editorSettings = createEditorSettings(site.index)
  return (
    <SiteSessionContext value={session}>
      <PricingContext value={pricing}>
        <EditorSettingsContext value={editorSettings}>
          <SiteRoutingContext value={routing}>
            <ViewAddressContext value={routing.address}>{props.children}</ViewAddressContext>
          </SiteRoutingContext>
        </EditorSettingsContext>
      </PricingContext>
    </SiteSessionContext>
  )
}

/** The one list a route shows, or null. */
function routeList(route: Route): CardNavListId | null {
  const list = listRouteOf(route)
  return list === null ? null : { type: list.page, slug: list.slug }
}
