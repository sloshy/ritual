import type { JSX } from '@solidjs/web'
import { Show } from 'solid-js'
import { formatUnitList } from '../i18n/format'
import type { NamedListRef } from '../list-view/combined-list'
import { useI18n } from '../ui/i18n'

/** Props of {@link FailedListsNote}. */
export type FailedListsNoteProps = {
  /** The lists that could not be loaded; nothing renders for none. */
  lists: readonly NamedListRef[]
}

/**
 * Says which lists a lookup could not load, where its results are shown: a
 * result drawn from the lists that did load is otherwise read as complete.
 */
export function FailedListsNote(props: FailedListsNoteProps): JSX.Element {
  const { t, locale } = useI18n()
  return (
    <Show when={props.lists.length > 0}>
      <div class="failed-lists-note" role="status">
        {t('site.lists.failedToLoad', {
          lists: formatUnitList(
            locale(),
            props.lists.map((list) => list.name),
          ),
        })}
      </div>
    </Show>
  )
}
