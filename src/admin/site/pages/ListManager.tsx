import type { JSX } from '@solidjs/web'
import {
  action,
  createMemo,
  createOptimisticStore,
  createProjection,
  createSignal,
  For,
  isPending,
  latest,
  onFlush,
  Show,
  snapshot,
} from 'solid-js'
import { NavLink } from '../components/NavLink'
import {
  DECK_FORMAT_KEYS,
  getDeckFormatLabel,
  parseDeckFormat,
  type DeckFormatKey,
} from '../../../list/deck-format'
import { listFileName } from '../../../list/list-file-name'
import { type ListType, LIST_TYPE_DISPLAY } from '../../../list/list-type'
import { useT, useTKey, useTSegments } from '../../../ui/i18n'
import { apiMessage } from '../../../api/result'
import type { SiteConfig } from '../../../config/ritual-config'
import { defaultSiteSelection } from '../../../config/list-selection'
import type { SyncMessage } from '../../../sync/message'
import { StatusAlerts } from '../components/StatusAlerts'
import { PageHeading } from '../components/PageHeading'
import * as api from '../api'
import { createNotice } from '../notice'
import { type ExcludeKey, setListHidden, withVisibility } from '../list-visibility'
import { call, reloaded } from '../../../ui/action'
import { LoadBoundary } from '../../../ui/LoadBoundary'
import { LoadingNote } from '../../../ui/LoadingNote'
import { EmphasizedMessage } from '../../../ui/EmphasizedMessage'
import { isParamSegment } from '../../../i18n/types'
import type { ParameterlessKey } from '../../../i18n/t'

type Category = 'decks' | 'collections' | 'wanted'
type ViewState = 'list' | 'create' | 'rename' | 'delete'
/**
 * The list a rename or delete form works on: a plain copy, so a reload cannot
 * change it under the form, carrying the type of the tab its row was shown on.
 */
type SelectedList = Readonly<{ listType: ListType; slug: string; name: string }>

/** One visibility toggle, computed by its handler from what is on screen. */
type VisibilityChange = {
  key: ExcludeKey
  listType: ListType
  name: string
  hidden: boolean
  /** The whole `site` object with the change made: the PUT replaces `site` wholesale. */
  nextSite: SiteConfig
}

type CategoryMeta = {
  /**
   * The category's plural name as a {@link MessageKey}, resolved at render time
   * so it follows the locale. The table below is built once at module load.
   */
  labelKey: ParameterlessKey
  icon: string
  /** The `site` selection key whose exclude list gates this category's visibility. */
  excludeKey: ExcludeKey
  /** The list type this category holds; also which Edit Lists tab edits it. */
  listType: ListType
  hasFormat: boolean
}

const CATEGORY_META: Record<Category, CategoryMeta> = {
  decks: {
    labelKey: LIST_TYPE_DISPLAY.deck.label,
    icon: LIST_TYPE_DISPLAY.deck.icon,
    excludeKey: 'excludeDecks',
    listType: 'deck',
    hasFormat: true,
  },
  collections: {
    labelKey: LIST_TYPE_DISPLAY.collection.label,
    icon: LIST_TYPE_DISPLAY.collection.icon,
    excludeKey: 'excludeCollections',
    listType: 'collection',
    hasFormat: false,
  },
  wanted: {
    labelKey: LIST_TYPE_DISPLAY.wanted.label,
    icon: LIST_TYPE_DISPLAY.wanted.icon,
    excludeKey: 'excludeWantedLists',
    listType: 'wanted',
    hasFormat: false,
  },
}

const CATEGORIES: Category[] = ['decks', 'collections', 'wanted']

export function ListManager(): JSX.Element {
  const t = useT()
  const tKey = useTKey()
  const tSegments = useTSegments()
  const [category, setCategory] = createSignal<Category>('decks')
  /** The current tab's lists. A tab change holds the old rows (dimmed) until the new ones arrive. */
  const items = createProjection<api.ListIndexItem[]>(
    () => api.listsOfType(CATEGORY_META[category()].listType),
    [],
    { key: 'slug' },
  )
  // The server's config, page-local: read when the page opens and again after
  // each saved toggle, so the toggles show the exclude lists the server holds.
  const config = createMemo(() => api.config())
  /** The `site` selection the toggles show; a toggle's optimistic write reverts by itself if the save fails. */
  const [site, setSite] = createOptimisticStore<SiteConfig>(
    () => structuredClone(config().site ?? defaultSiteSelection()),
    defaultSiteSelection(),
  )
  const notice = createNotice()
  // The view and its forms start over on every category switch.
  const [view, setView] = createSignal<ViewState>((): ViewState => {
    void category()
    return 'list'
  })
  const [selected, setSelected] = createSignal<SelectedList | null>(() => {
    void category()
    return null
  })

  const [newName, setNewName] = createSignal(() => {
    void category()
    return ''
  })
  const [newFormat, setNewFormat] = createSignal<DeckFormatKey>((): DeckFormatKey => {
    void category()
    return 'commander'
  })
  const [renameName, setRenameName] = createSignal(() => {
    void category()
    return ''
  })
  const [deleteConfirm, setDeleteConfirm] = createSignal(() => {
    void category()
    return ''
  })

  const meta = createMemo((): CategoryMeta => CATEGORY_META[category()])
  /**
   * The list type the current tab edits — the `$select` branch every message on
   * this page keys off. Verb + capitalized noun concatenation ("Create New " +
   * "Deck") survives neither case nor gender, so each phrase is a whole message
   * per list type instead.
   */
  const listType = createMemo((): ListType => meta().listType)

  // Three sentences that carry markup around one parameter. Rendered as segments
  // so the marked-up word can sit anywhere in the sentence — a `prefix`/`suffix`
  // pair would pin it to the middle of the English word order.
  const codeFileName = (
    key: 'admin.list.fileNameHint' | 'admin.list.newFileNameHint',
    file: string,
  ) => (
    <For each={tSegments(key, { file })} keyed={false}>
      {(segment) => (
        <Show when={isParamSegment(segment())} fallback={segment().value}>
          <code>{segment().value}</code>
        </Show>
      )}
    </For>
  )
  const fileNameHint = (file: string) => codeFileName('admin.list.fileNameHint', file)
  const newFileNameHint = (file: string) => codeFileName('admin.list.newFileNameHint', file)

  const boldName = (
    key: 'admin.list.renamingWhich' | 'admin.list.deleteConfirmLabel',
    name: string,
  ) => <EmphasizedMessage segments={tSegments(key, { name })} />

  const deleteWarning = (name: string) => (
    <EmphasizedMessage
      segments={tSegments('admin.list.deleteWarning', { listType: listType(), name })}
      param="name"
    />
  )

  // The file each form would write, or null when the typed name has no characters
  // usable in one. Single source of truth for the preview, the submit button, and
  // the submit handlers, so the Enter key cannot bypass what the button blocks.
  const newFile = createMemo((): string | null => listFileName(newName()))
  const renameFile = createMemo((): string | null => listFileName(renameName()))

  // A list is public unless its display name is on the current category's
  // exclude list; toggling visibility edits only that list (never the include list).
  const isPublic = (name: string): boolean => !site[meta().excludeKey].includes(name)
  /**
   * The rows on screen are the previous tab's while the next tab's load is held:
   * they dim, and nothing on them can be acted on (a form opened from one would
   * land on the new tab).
   */
  const stale = (): boolean => isPending(() => items.length)

  const resetForms = () => {
    setNewName('')
    setNewFormat('commander')
    setRenameName('')
    setDeleteConfirm('')
    setSelected(null)
  }

  /**
   * Flip a list's public visibility: shown at once through the optimistic store,
   * by the same rule that built the `nextSite` the PUT sends. Sending the whole
   * `site` keeps the deployment and include settings.
   */
  const toggleVisibility = action(function* (change: VisibilityChange) {
    notice.begin()
    setSite((draft) => setListHidden(draft[change.key], change.name, change.hidden))
    try {
      yield api.saveConfig({ site: change.nextSite })
    } catch (error) {
      notice.fail(error, apiMessage('admin.list.visibilityFailed', { listType: change.listType }))
      return
    }
    notice.succeed(
      apiMessage(change.hidden ? 'admin.list.nowHidden' : 'admin.list.nowVisible', {
        name: change.name,
      }),
    )
    yield reloaded(config)
  })

  /**
   * The body of the three form actions: one list request that ends the form on
   * success. The server's sentence, the closed form and the re-read rows land
   * together, so the busy label stays until the fresh rows are on screen.
   */
  function* submitForm(
    request: () => Promise<SyncMessage | null>,
    fallback: SyncMessage,
  ): Generator<Promise<unknown>, void, unknown> {
    notice.begin()
    let message: SyncMessage | null
    try {
      message = yield* call(request())
    } catch (error) {
      notice.fail(error, fallback)
      return
    }
    notice.succeed(message)
    resetForms()
    setView('list')
    yield reloaded(items)
  }

  const create = action(function* (listType: ListType, body: api.CreateListBody) {
    yield* submitForm(
      () => api.createList(listType, body),
      apiMessage('admin.list.createFailed', { listType }),
    )
  })

  const rename = action(function* (listType: ListType, slug: string, newName: string) {
    yield* submitForm(
      () => api.renameList(listType, slug, newName),
      apiMessage('admin.list.renameFailed', { listType }),
    )
  })

  // The server's success sentence names the trash folder the files moved to.
  const remove = action(function* (listType: ListType, slug: string, confirmName: string) {
    yield* submitForm(
      () => api.deleteList(listType, slug, confirmName),
      apiMessage('admin.list.deleteFailed', { listType }),
    )
  })

  // Up from the click that starts one of the page's actions until that action
  // settles: one at a time, so two whole-`site` PUTs can never interleave. A
  // plain flag, because `notice.busy()` reads its old value for the rest of the
  // frame that raised it.
  let running = false
  /** Start `run` unless one of the page's actions is out; whether it started. */
  const start = (run: () => Promise<void>): boolean => {
    if (running) return false
    running = true
    run()
      .catch((error: unknown) => console.error(error))
      .finally(() => {
        running = false
      })
    return true
  }

  const handleToggle = (name: string, input: HTMLInputElement) => {
    const { excludeKey: key, listType: type } = meta()
    const hidden = isPublic(name)
    const nextSite = withVisibility(snapshot(site), key, name, hidden)
    // A refused click has already flipped the box; put it back (checked is
    // public), as nothing changed that would re-apply the binding.
    if (!start(() => toggleVisibility({ key, listType: type, name, hidden, nextSite }))) {
      input.checked = hidden
    }
  }

  const handleCreate = () => {
    const type = listType()
    const trimmed = newName().trim()
    if (!trimmed || !newFile()) return
    const body: api.CreateListBody = { name: trimmed }
    if (meta().hasFormat) body.format = newFormat()
    start(() => create(type, body))
  }

  const handleRename = () => {
    const item = selected()
    if (!item || item.listType !== listType()) return
    const trimmed = renameName().trim()
    if (!trimmed || !renameFile() || trimmed === item.name) return
    start(() => rename(item.listType, item.slug, trimmed))
  }

  const handleDelete = () => {
    const item = selected()
    if (!item || item.listType !== listType()) return
    const confirmName = deleteConfirm()
    if (confirmName !== item.name) return
    start(() => remove(item.listType, item.slug, confirmName))
  }

  const selectCategory = (c: Category) => {
    notice.clear()
    resetForms()
    setView('list')
    // The tab change starts in the next flush: a write in this frame would be
    // held with the new tab's load, so the open form and the alert would stay
    // up until the new rows arrive. Closed first, no form is part of the hold.
    onFlush(() => setCategory(c))
  }

  const openCreate = () => {
    resetForms()
    setView('create')
  }

  const openRename = (item: api.ListIndexItem) => {
    resetForms()
    setSelected({ listType: listType(), slug: item.slug, name: item.name })
    setRenameName(item.name)
    setView('rename')
  }

  const openDelete = (item: api.ListIndexItem) => {
    resetForms()
    setSelected({ listType: listType(), slug: item.slug, name: item.name })
    setView('delete')
  }

  const cancel = () => {
    resetForms()
    setView('list')
  }

  return (
    <div>
      <PageHeading page="list-manager" />

      <div class="list-type-tabs">
        <For each={CATEGORIES}>
          {(c) => (
            <button
              class="list-type-tab"
              data-active={latest(category) === c ? 'true' : undefined}
              disabled={notice.busy()}
              onClick={() => selectCategory(c)}
            >
              <span class="nav-icon">{CATEGORY_META[c].icon}</span>
              {tKey(CATEGORY_META[c].labelKey)}
            </button>
          )}
        </For>
      </div>

      {/* Outside the boundary: a re-read that fails after a save replaces the
          content with the failure, and the outcome of the save stays up. */}
      <StatusAlerts status={notice.status()} error={notice.error()} />

      <LoadBoundary fallback={<LoadingNote>{t('admin.app.loading')}</LoadingNote>}>
        <Show when={view() === 'list'}>
          <div>
            <div class="deck-manager-actions">
              <button class="btn btn-primary" onClick={openCreate} disabled={stale()}>
                {t('admin.list.newButton', { listType: listType() })}
              </button>
            </div>

            <Show
              when={items.length > 0}
              fallback={<p class="text-muted">{t('admin.list.empty', { listType: listType() })}</p>}
            >
              <div class={['deck-list', { 'is-pending': stale() }]}>
                <For each={items}>
                  {(item) => {
                    const pub = () => isPublic(item.name)
                    return (
                      <div class="deck-list-item">
                        <div>
                          <span class="deck-name">{item.name}</span>
                          <span class="deck-slug">{item.slug}</span>
                        </div>
                        <div class="deck-list-actions">
                          <label
                            class="visibility-toggle"
                            title={t('admin.list.visibilityTitle', { listType: listType() })}
                          >
                            <input
                              type="checkbox"
                              name="visibility"
                              checked={pub()}
                              disabled={notice.busy() || stale()}
                              onChange={(e) => handleToggle(item.name, e.currentTarget)}
                            />
                            <span class="visibility-toggle-track" aria-hidden="true" />
                            <span class="visibility-toggle-label">
                              {pub() ? t('admin.list.public') : t('admin.list.hidden')}
                            </span>
                          </label>
                          <NavLink
                            page="list-editor"
                            options={{ listType: meta().listType, slug: item.slug }}
                            class="btn btn-secondary btn-sm"
                          >
                            {t('admin.list.edit')}
                          </NavLink>
                          <button
                            class="btn btn-secondary btn-sm"
                            disabled={stale()}
                            onClick={() => openRename(item)}
                          >
                            {t('admin.list.rename')}
                          </button>
                          <button
                            class="btn btn-danger btn-sm"
                            disabled={stale()}
                            onClick={() => openDelete(item)}
                          >
                            {t('admin.list.delete')}
                          </button>
                        </div>
                      </div>
                    )
                  }}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={view() === 'create'}>
          <div class="form-container">
            <h3 class="section-subheading">
              {t('admin.list.createTitle', { listType: listType() })}
            </h3>
            <div>
              <label class="form-label">
                {t('admin.list.nameLabel', { listType: listType() })}
              </label>
              <input
                type="text"
                class="form-input"
                placeholder={t('admin.list.namePlaceholder', { listType: listType() })}
                value={newName()}
                disabled={notice.busy()}
                onInput={(e) => setNewName(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreate()
                }}
                autofocus
              />
              <Show when={newName().trim()}>
                <Show
                  when={newFile()}
                  fallback={
                    <p class="form-hint form-hint-top text-danger">
                      {t('admin.list.unusableName')}
                    </p>
                  }
                >
                  {(fileName) => <p class="form-hint form-hint-top">{fileNameHint(fileName())}</p>}
                </Show>
              </Show>
            </div>
            <Show when={meta().hasFormat}>
              <div>
                <label class="form-label">{t('admin.list.formatLabel')}</label>
                <select
                  class="form-input"
                  value={newFormat()}
                  disabled={notice.busy()}
                  onChange={(e) =>
                    setNewFormat(parseDeckFormat(e.currentTarget.value) ?? 'commander')
                  }
                >
                  <For each={DECK_FORMAT_KEYS}>
                    {(key) => <option value={key}>{getDeckFormatLabel(key)}</option>}
                  </For>
                </select>
              </div>
            </Show>
            <div class="form-actions">
              <button
                class="btn btn-primary"
                onClick={handleCreate}
                disabled={notice.busy() || !newFile()}
              >
                {notice.busy()
                  ? t('admin.list.creating')
                  : t('admin.list.createButton', { listType: listType() })}
              </button>
              <button class="btn btn-secondary" onClick={cancel} disabled={notice.busy()}>
                {t('ui.dialog.cancel')}
              </button>
            </div>
          </div>
        </Show>

        <Show when={view() === 'rename'}>
          <Show when={selected()}>
            {(item) => (
              <div class="form-container">
                <h3 class="section-subheading">
                  {t('admin.list.renameTitle', { listType: listType() })}
                </h3>
                <p class="text-muted">{boldName('admin.list.renamingWhich', item().name)}</p>
                <div>
                  <label class="form-label">{t('admin.list.newNameLabel')}</label>
                  <input
                    type="text"
                    class="form-input"
                    value={renameName()}
                    disabled={notice.busy()}
                    onInput={(e) => setRenameName(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleRename()
                    }}
                    autofocus
                  />
                  <Show when={renameName().trim()}>
                    <Show
                      when={renameFile()}
                      fallback={
                        <p class="form-hint form-hint-top text-danger">
                          {t('admin.list.unusableName')}
                        </p>
                      }
                    >
                      {(fileName) => (
                        <p class="form-hint form-hint-top">{newFileNameHint(fileName())}</p>
                      )}
                    </Show>
                  </Show>
                </div>
                <div class="form-actions">
                  <button
                    class="btn btn-primary"
                    onClick={handleRename}
                    disabled={notice.busy() || !renameFile() || renameName() === item().name}
                  >
                    {notice.busy() ? t('admin.list.renaming') : t('admin.list.rename')}
                  </button>
                  <button class="btn btn-secondary" onClick={cancel} disabled={notice.busy()}>
                    {t('ui.dialog.cancel')}
                  </button>
                </div>
              </div>
            )}
          </Show>
        </Show>

        <Show when={view() === 'delete'}>
          <Show when={selected()}>
            {(item) => (
              <div class="form-container">
                <h3 class="section-subheading text-danger">
                  {t('admin.list.deleteTitle', { listType: listType() })}
                </h3>
                <div class="delete-warning-box">
                  <p>{deleteWarning(item().name)}</p>
                </div>
                <div>
                  <label class="form-label">
                    {boldName('admin.list.deleteConfirmLabel', item().name)}
                  </label>
                  <input
                    type="text"
                    class="form-input"
                    placeholder={item().name}
                    value={deleteConfirm()}
                    disabled={notice.busy()}
                    onInput={(e) => setDeleteConfirm(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleDelete()
                    }}
                    autofocus
                  />
                </div>
                <div class="form-actions">
                  <button
                    class="btn btn-delete"
                    onClick={handleDelete}
                    disabled={notice.busy() || deleteConfirm() !== item().name}
                  >
                    {notice.busy()
                      ? t('admin.list.deleting')
                      : t('admin.list.deleteButton', { listType: listType() })}
                  </button>
                  <button class="btn btn-secondary" onClick={cancel} disabled={notice.busy()}>
                    {t('ui.dialog.cancel')}
                  </button>
                </div>
              </div>
            )}
          </Show>
        </Show>
      </LoadBoundary>
    </div>
  )
}
