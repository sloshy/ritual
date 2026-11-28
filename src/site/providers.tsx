import type { JSX } from '@solidjs/web'
import type { ParentProps } from 'solid-js'
import { CardSelectionContext, createSelectionStore } from '../list-view/useCardSelection'
import { inertNavigationGuard, NavigationGuardContext } from '../editor/navigation-guard'
import { createSessionCache, SessionCacheContext } from '../list-view/session-cache'
import { createI18nStore, I18nProvider } from '../ui/i18n'
import { createPromptHost, PromptHostContext } from '../ui/prompt-host'
import { MOVE_PROMPT } from '../list-view/move-prompt'
import { PRINTING_PROMPT } from '../list-view/printing-prompt'
import { FIND_PRINTINGS_PROMPT } from '../list-view/find-printings'
import { EDITOR_SHELL_PROMPTS } from '../editor/shell-prompts'
import { KEEP_TRADE_PROMPT } from './keep-trade-prompt'
import { EditChromeProvider } from './editor/edit-chrome'
import { syncFaviconToTheme } from './useFavicon'
import { createThemeStore, ThemeContext } from './useTheme'

/**
 * The public site's root stores, created once and provided to the whole app,
 * and the favicon effect that follows the theme.
 *
 * The prompt host offers the dialogs this app renders: `App` mounts the move,
 * printing, keep-trade and Find Other Printings dialogs, and each editor shell
 * the tags and categories dialogs.
 *
 * The i18n store wraps everything, the theme store included: `useT()` reads its
 * locale signal on every call, so a language switch re-renders the whole tree
 * rather than only the components that happen to remount.
 */
export function SiteProviders(props: ParentProps): JSX.Element {
  const theme = createThemeStore()
  syncFaviconToTheme(theme)
  const i18nStore = createI18nStore()
  const prompts = createPromptHost([
    MOVE_PROMPT,
    PRINTING_PROMPT,
    ...EDITOR_SHELL_PROMPTS,
    FIND_PRINTINGS_PROMPT,
    KEEP_TRADE_PROMPT,
  ])
  const selection = createSelectionStore()
  const sessionCache = createSessionCache()
  return (
    <I18nProvider store={i18nStore}>
      <ThemeContext value={theme}>
        <PromptHostContext value={prompts}>
          <NavigationGuardContext value={inertNavigationGuard}>
            <CardSelectionContext value={selection}>
              <SessionCacheContext value={sessionCache}>
                <EditChromeProvider>{props.children}</EditChromeProvider>
              </SessionCacheContext>
            </CardSelectionContext>
          </NavigationGuardContext>
        </PromptHostContext>
      </ThemeContext>
    </I18nProvider>
  )
}
