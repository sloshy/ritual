import type { JSX } from '@solidjs/web'
import type { ParentProps } from 'solid-js'
import { inertNavigationGuard, NavigationGuardContext } from '../editor/navigation-guard'
import { createI18nStore, I18nProvider } from '../ui/i18n'
import { EditChromeProvider } from './editor/edit-chrome'
import { syncFaviconToTheme } from './useFavicon'
import { createThemeStore, ThemeContext } from './useTheme'

/**
 * The public site's root stores, created once and provided to the whole app,
 * and the favicon effect that follows the theme.
 *
 * The i18n store wraps everything, the theme store included: `useT()` reads its
 * locale signal on every call, so a language switch re-renders the whole tree
 * rather than only the components that happen to remount.
 */
export function SiteProviders(props: ParentProps): JSX.Element {
  const theme = createThemeStore()
  syncFaviconToTheme(theme)
  const i18nStore = createI18nStore()
  return (
    <I18nProvider store={i18nStore}>
      <ThemeContext value={theme}>
        <NavigationGuardContext value={inertNavigationGuard}>
          <EditChromeProvider>{props.children}</EditChromeProvider>
        </NavigationGuardContext>
      </ThemeContext>
    </I18nProvider>
  )
}
