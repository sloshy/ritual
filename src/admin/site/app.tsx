import '../../ui/dev-attribution'
import { dynamic, render } from '@solidjs/web'
import {
  action,
  type Component,
  createEffect,
  createMemo,
  createOptimistic,
  onSettled,
  Show,
  Switch,
  Match,
  useContext,
} from 'solid-js'
import { type Page, RoutingContext, createRouting } from './routing'
import { PRINTING_PROMPT } from '../../list-view/printing-prompt'
import { TradePrintingPicker } from '../../site/TradePrintingPicker'
import { MOVE_PROMPT } from '../../list-view/move-prompt'
import { MoveTargetPicker } from '../../site/MoveTargetPicker'
import { CardArtModal } from './components/CardArtModal'
import { CARD_ART_PROMPT } from './card-art-prompt'
import { PromptOutlet } from '../../ui/PromptOutlet'
import { Layout } from './components/Layout'
import { AuthGuard } from './components/AuthGuard'
import { NavigationGuardContext, createNavigationGuard } from '../../editor/navigation-guard'
import { Dashboard } from './pages/Dashboard'
import { ImportDeck } from './pages/ImportDeck'
import { ImportCsv } from './pages/ImportCsv'
import { ImportChanges } from './pages/ImportChanges'
import { BuildSite } from './pages/BuildSite'
import { CacheRefresh } from './pages/CacheRefresh'
import { DeckSync } from './pages/DeckSync'
import { CollectionSync } from './pages/CollectionSync'
import { ArchidektLogin } from './pages/ArchidektLogin'
import { Settings } from './pages/Settings'
import { AuditLog } from './pages/AuditLog'
import { ListEditor } from './pages/ListEditor'
import { ListManager } from './pages/ListManager'
import { MoveCards } from './pages/MoveCards'
import { History } from './pages/History'
import { setBuylistFetcher, setBuylistQuotesOnline } from '../../list-view/buylist-quotes'
import { setListShareSource } from '../../site/list-shares'
import { adminBuylistFetcher } from './editor-backend'
import { adminListShareSource } from './share-source'
import { setSellModeEnabled } from './sell-enabled'
import * as api from './api'
import { AdminApiError } from './api-client'
import { reloaded } from '../../ui/action'
import { LoadBoundary } from '../../ui/LoadBoundary'
import { LoadingNote } from '../../ui/LoadingNote'
import { AdminSessionContext } from './admin-session'
import { AdminConfigContext } from './admin-config'
import { useI18n } from '../../ui/i18n'
import { registerAdminMessages } from '../../i18n/register/admin'
import { useAdminLocale } from './hooks/useAdminLocale'
import { AdminConfigProviders, AdminProviders } from './providers'

// The English catalog is registered per surface, not imported by the runtime:
// this is what keeps the CLI's `cli.*` / `help.*` inventory —
// half the catalog — out of this bundle. Module scope, before anything renders.
registerAdminMessages()

// The shared list pages fetch buylist quotes through a module-level transport;
// on admin that transport must carry the session cookie. Installed once, at
// module load, before any page mounts.
setBuylistFetcher(adminBuylistFetcher)
// Admin always has its own API behind it, so the printing pickers may quote
// printings on demand rather than waiting for a list to carry them baked.
setBuylistQuotesOnline(true)
// The share filters ("Shares cards with") load other lists' saved contents
// through the credentialed admin load routes rather than baked detail JSON.
setListShareSource(adminListShareSource)

/** The component each page renders. Typed by {@link Page}, so a new page cannot be forgotten. */
const PAGE_COMPONENTS: Record<Page, Component> = {
  dashboard: Dashboard,
  'list-editor': ListEditor,
  'list-manager': ListManager,
  'move-cards': MoveCards,
  history: History,
  'import-deck': ImportDeck,
  'import-csv': ImportCsv,
  'import-changes': ImportChanges,
  'build-site': BuildSite,
  'cache-refresh': CacheRefresh,
  'deck-sync': DeckSync,
  'collection-sync': CollectionSync,
  'archidekt-login': ArchidektLogin,
  settings: Settings,
  'audit-log': AuditLog,
}

function App() {
  const { t, setLocale: publishLocale } = useI18n()
  const uiLocale = useAdminLocale()
  // `useAdminLocale` owns resolution and dictionary loading (plain module state,
  // which Solid cannot observe); mirroring what it applied into the i18n store is
  // what makes every `t()` in the tree re-render on a switch.
  createEffect(uiLocale, (locale) => {
    publishLocale(locale)
  })

  const session = useContext(AdminSessionContext)
  const admin = useContext(AdminConfigContext)

  // Feeds `sell-enabled.ts`, the module flag every sell surface reads, from the
  // server's status; the pricing store replaces both. The compute waits while
  // the status is pending, and a failed status is shown by the boot boundary.
  createEffect(() => session.status().sellMode, {
    effect: (enabled) => setSellModeEnabled(enabled),
    error: () => {},
  })

  const navigationGuard = createNavigationGuard()
  // Every navigation — link, dashboard card, or the browser's Back/Forward —
  // runs through the guard, so leaving an editor with unsaved changes still
  // confirms first.
  const routing = createRouting(navigationGuard.attempt)
  // Memoized: the route also changes when the editor tracks its list selection
  // in the URL, which must not disturb the page or the nav's active states.
  const page = createMemo(() => routing.route().page)
  const ActivePage = dynamic(() => PAGE_COMPONENTS[page()])

  onSettled(() => {
    // Warn before a full-page reload or tab close while an editor has unsaved
    // changes; in-app navigation is handled by the guard's confirm dialog.
    const warnOnUnload = (e: BeforeUnloadEvent) => {
      if (!navigationGuard.isDirty()) return
      e.preventDefault()
      // Legacy browsers require a returnValue to trigger the native prompt.
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warnOnUnload)
    return () => window.removeEventListener('beforeunload', warnOnUnload)
  })

  // Called by the sign-in form's action after its last request, so these writes
  // land with it: the form stays busy until the shell, built once the config has
  // answered, replaces it. The status is re-read after any sign-in, so after
  // account setup `setupRequired` is already false when the shell appears.
  const completeSignIn = (): Promise<void> => {
    session.setSignedIn(true)
    return reloaded(session.status)
  }
  // The account exists but the sign-in after it failed: the re-read status
  // turns the create-account form into the sign-in form.
  const accountCreated = (): Promise<void> => reloaded(session.status)

  const [signingOut, setSigningOut] = createOptimistic(false)
  const logout = action(function* () {
    setSigningOut(true)
    try {
      yield api.logout()
    } catch (error) {
      // The cookie may survive a failed request; the UI signs out all the same.
      if (!(error instanceof AdminApiError)) console.error(error)
    }
    session.setSignedIn(false)
  })

  return (
    <LoadBoundary
      fallback={
        <div class="flex-center-vh">
          <LoadingNote>{t('admin.app.loading')}</LoadingNote>
        </div>
      }
    >
      <Switch>
        {/* One form for both: a setup whose sign-in fails becomes the sign-in
            form in place, keeping its message and what was typed. */}
        <Match when={session.status().setupRequired || !session.signedIn()}>
          <AuthGuard
            mode={session.status().setupRequired ? 'setup' : 'login'}
            totpEnabled={session.status().totpEnabled}
            onSignedIn={completeSignIn}
            onAccountCreated={accountCreated}
          />
        </Match>
        <Match when={session.signedIn()}>
          {/* No boundary in this branch: signing in is held until the config
              has answered, so the shell is built once, configured. */}
          <Show when={admin.source()}>
            <AdminConfigProviders>
              <NavigationGuardContext value={navigationGuard}>
                <RoutingContext value={routing}>
                  <Layout
                    about={session.status().about}
                    signingOut={signingOut()}
                    onLogout={() => navigationGuard.attempt(() => void logout())}
                  >
                    {/* Keyed on the navigation, so arriving at a page — including the
                        one already open, at a different list — always starts it fresh,
                        while the page's own URL updates leave it mounted. */}
                    <Show when={routing.navKey()} keyed>
                      <ActivePage />
                    </Show>
                    {/* Shared picker for choosing a move destination (section or list). */}
                    <PromptOutlet prompt={MOVE_PROMPT}>
                      {(prompt, close) => <MoveTargetPicker prompt={prompt} onClose={close} />}
                    </PromptOutlet>

                    {/* Custom-art dialog, opened from any editor's card context menu. */}
                    <PromptOutlet prompt={CARD_ART_PROMPT}>
                      {(prompt, close) => <CardArtModal prompt={prompt} onClose={close} />}
                    </PromptOutlet>

                    {/* Shared printing picker for moving a printing-less card into a collection. */}
                    <PromptOutlet prompt={PRINTING_PROMPT}>
                      {(prompt) => (
                        <TradePrintingPicker
                          cardName={prompt.cardName}
                          printings={prompt.printings}
                          loading={false}
                          currency="usd"
                          onSelect={(printing, finish) => prompt.onSelect(printing, finish)}
                          onClose={() => prompt.onSkip()}
                        />
                      )}
                    </PromptOutlet>
                  </Layout>
                </RoutingContext>
              </NavigationGuardContext>
            </AdminConfigProviders>
          </Show>
        </Match>
      </Switch>
    </LoadBoundary>
  )
}

function Root() {
  return (
    <AdminProviders>
      <App />
    </AdminProviders>
  )
}

const root = document.getElementById('app')
if (root) {
  render(() => <Root />, root)
}
