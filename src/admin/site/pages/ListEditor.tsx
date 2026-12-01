import type { JSX } from '@solidjs/web'
import { createMemo, Switch, Match, For } from 'solid-js'
import { type ListType, LIST_TYPES, LIST_TYPE_DISPLAY } from '../../../list/list-type'
import { useTKey } from '../../../ui/i18n'
import { useNavigationGuard } from '../../../editor/navigation-guard'
import { useRouting, type EditorTarget } from '../routing'
import { useAdminConfigDefaults } from '../hooks/useAdminConfigDefaults'
import { DeckEditor } from './DeckEditor'
import { CollectionEditor } from './CollectionEditor'
import { WantedListEditor } from './WantedListEditor'
import { PageHeading } from '../components/PageHeading'

/** What every admin list editor takes from its page: the list the URL names, and how to name another. */
export type EditorSlugProps = {
  /** The list the URL names, or null when none is selected. */
  slug: string | null
  /** Select another list (or none): the page writes it into the URL. */
  onSelectSlug: (slug: string | null) => void
}

/**
 * Single "Edit Lists" page hosting all three list editors. A type tab selects
 * which editor mounts; each editor supplies its own type-specific behavior
 * (commander sections, condition tracking, printing requirements, etc.).
 *
 * The open tab and the list being edited are the page URL's
 * (`#/edit/<type>/<slug>`): a tab or a list picked here rewrites it, so the
 * address bar always names what is on screen and the link can be shared.
 */
export function ListEditor(): JSX.Element {
  const tKey = useTKey()
  const routing = useRouting()
  const navigationGuard = useNavigationGuard()
  useAdminConfigDefaults()

  const editing = createMemo((): EditorTarget | undefined => {
    const route = routing.route()
    return route.page === 'list-editor' ? route.editing : undefined
  })
  const activeType = createMemo((): ListType => editing()?.listType ?? 'deck')
  const slug = createMemo((): string | null => editing()?.slug ?? null)

  // Selections made on this page rewrite the current history entry rather than
  // adding one, so Back leaves the editor instead of stepping through the lists
  // that were opened in it.
  const open = (listType: ListType, next: string | null): void =>
    routing.replace({ page: 'list-editor', editing: { listType, slug: next ?? undefined } })

  const selectType = (type: ListType) => {
    if (type === activeType()) return
    // Switching tabs unmounts the active editor; route through the guard so any
    // unsaved changes prompt for confirmation before they are dropped.
    navigationGuard.attempt(() => open(type, null))
  }

  return (
    <div>
      <PageHeading page="list-editor" />

      <div class="list-type-tabs">
        <For each={LIST_TYPES}>
          {(type) => (
            <button
              class="list-type-tab"
              data-active={activeType() === type ? 'true' : undefined}
              onClick={() => selectType(type)}
            >
              <span class="nav-icon">{LIST_TYPE_DISPLAY[type].icon}</span>
              {tKey(LIST_TYPE_DISPLAY[type].label)}
            </button>
          )}
        </For>
      </div>

      <Switch>
        <Match when={activeType() === 'deck'}>
          <DeckEditor slug={slug()} onSelectSlug={(next) => open('deck', next)} />
        </Match>
        <Match when={activeType() === 'collection'}>
          <CollectionEditor slug={slug()} onSelectSlug={(next) => open('collection', next)} />
        </Match>
        <Match when={activeType() === 'wanted'}>
          <WantedListEditor slug={slug()} onSelectSlug={(next) => open('wanted', next)} />
        </Match>
      </Switch>
    </div>
  )
}
