import type { Component } from 'solid-js'
import { For, Show } from 'solid-js'
import { useT } from '../ui/i18n'
import { useStuck } from './useStuck'
import {
  INDEX_GROUP_OPTIONS,
  INDEX_SORT_OPTIONS,
  parseIndexGroup,
  parseIndexSort,
  type IndexGroup,
  type IndexSort,
} from './index-filter'

export interface IndexToolbarProps {
  sort: IndexSort
  onSortChange: (sort: IndexSort) => void
  reverse: boolean
  onReverseToggle: () => void
  /**
   * Grouping is only offered when both `group` and `onGroupChange` are provided
   * (the decks tab). Collection and wanted-list tabs omit them, and the Group
   * selector is left out of the toolbar entirely.
   */
  group?: IndexGroup
  onGroupChange?: (group: IndexGroup) => void
}

export const IndexToolbar: Component<IndexToolbarProps> = (props) => {
  const t = useT()
  const { stuck, sentinelRef } = useStuck()
  return (
    <>
      <div ref={sentinelRef} aria-hidden="true" class="toolbar-sentinel" />
      <div class={['toolbar', { 'is-stuck': stuck() }]}>
        <Show when={props.onGroupChange}>
          {(onGroupChange) => (
            <div class="toolbar-group">
              <label class="toolbar-label">{t('site.toolbar.groupLabel')}</label>
              <select
                class="toolbar-select"
                value={props.group ?? 'none'}
                onChange={(e) => onGroupChange()(parseIndexGroup(e.currentTarget.value))}
              >
                {/* The options carry message *keys*: the table is built once at
                    import, so a table of rendered labels would leave this
                    dropdown in the boot-time language after a locale switch. */}
                <For each={INDEX_GROUP_OPTIONS}>
                  {(opt) => <option value={opt.value}>{t(opt.label)}</option>}
                </For>
              </select>
            </div>
          )}
        </Show>
        <div class="toolbar-group">
          <label class="toolbar-label">{t('site.toolbar.sortLabel')}</label>
          <select
            class="toolbar-select"
            value={props.sort}
            onChange={(e) => props.onSortChange(parseIndexSort(e.currentTarget.value))}
          >
            <For each={INDEX_SORT_OPTIONS}>
              {(opt) => <option value={opt.value}>{t(opt.label)}</option>}
            </For>
          </select>
        </div>
        <button
          type="button"
          class={['toolbar-toggle', { active: props.reverse }]}
          aria-pressed={props.reverse ? 'true' : 'false'}
          onClick={() => props.onReverseToggle()}
        >
          <span aria-hidden="true">↑↓</span> {t('site.toolbar.reverse')}
        </button>
      </div>
    </>
  )
}
