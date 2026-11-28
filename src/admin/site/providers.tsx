import type { JSX } from '@solidjs/web'
import type { ParentProps } from 'solid-js'
import { CardSelectionContext, createSelectionStore } from '../../list-view/useCardSelection'
import { createI18nStore, I18nProvider } from '../../ui/i18n'
import { bootAdminLocale } from './hooks/useAdminLocale'

/**
 * The admin app's root stores, created once and provided to the whole app.
 *
 * The i18n store wraps everything: `useT()` reads its locale signal on every
 * call, so a language switch re-renders every translated string in one pass.
 * The boot resolution runs before the store is created, so the sign-in screen,
 * which mounts long before `/api/config` can be read, already speaks the
 * remembered language.
 */
export function AdminProviders(props: ParentProps): JSX.Element {
  bootAdminLocale()
  const i18nStore = createI18nStore()
  const selection = createSelectionStore()
  return (
    <I18nProvider store={i18nStore}>
      <CardSelectionContext value={selection}>{props.children}</CardSelectionContext>
    </I18nProvider>
  )
}
