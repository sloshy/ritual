import type { JSX } from '@solidjs/web'
import { For, Show, useContext, type ParentProps } from 'solid-js'
import { useI18n } from '../ui/i18n'
import { LoadBoundary } from '../ui/LoadBoundary'
import { LoadFailed } from '../ui/LoadFailed'
import { LoadingSpinner } from '../ui/LoadingSpinner'
import { FlameIcon } from './FlameIcon'
import { NAV_DESTINATIONS } from './nav-destinations'
import { SiteDataContext } from './site-data'

/** Props of {@link SiteBoot}. */
export type SiteBootProps = ParentProps

/**
 * The boot gate: the app below is constructed once the site's index (and the
 * boot locale's dictionary) has its first value, so nothing under it handles
 * "index not loaded". Until then the frame shows a spinner; a first load that
 * fails shows the failure with Try again. The `Show` is the gate: it is what
 * keeps the children from being constructed while the index is pending.
 */
export function SiteBoot(props: SiteBootProps): JSX.Element {
  const site = useContext(SiteDataContext)
  // Both the index and the boot locale have a first value.
  const ready = (): boolean => Boolean(site.index() && site.bootLocale())
  return (
    <LoadBoundary
      fallback={
        <BootScreen>
          <LoadingSpinner />
        </BootScreen>
      }
      failed={(error, retry) => (
        <BootScreen>
          <LoadFailed error={error()} onRetry={retry} />
        </BootScreen>
      )}
    >
      <Show when={ready()}>{props.children}</Show>
    </LoadBoundary>
  )
}

type BootScreenProps = ParentProps

/**
 * The app frame without anything the index decides, so the first paint looks
 * like the app's and nothing shifts when the app replaces it.
 */
function BootScreen(props: BootScreenProps): JSX.Element {
  const { t } = useI18n()
  return (
    <div class="site-app app-padding">
      <header class="site-header">
        <div class="site-header-main">
          <a href="#/" class="site-logo">
            <FlameIcon class="site-logo-icon" />
            {/* i18n-exempt: the program's own name, never translated. */}
            <span class="site-logo-text">Ritual</span>
          </a>
          <span class="site-nav-sep">|</span>
          <nav class="site-nav">
            <For each={NAV_DESTINATIONS}>
              {(d) => (
                <a href={d.href} class="site-nav-link site-nav-link-inactive">
                  {t(d.label)}
                </a>
              )}
            </For>
          </nav>
        </div>
      </header>
      <main class="site-main">{props.children}</main>
    </div>
  )
}
