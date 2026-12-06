/**
 * What the three admin list editors share: the page's backend half (its
 * defaults, lists, pricing, prompts, selection and transport), the state of
 * the Labels and Cover Image dialogs with the adoption of their answers, and
 * the editor's place among the list views the shell's bulk actions see.
 */

import {
  createMemo,
  createSignal,
  onCleanup,
  useContext,
  type Accessor,
  type Signal,
} from 'solid-js'
import { apiMessage } from '../../api/result'
import type { EditorHostConfig, PickedSelection, UseEditorResult } from '../../editor/editor-config'
import type { LoadMarker, MetadataAdoption } from '../../editor/editor-model'
import type { SwapSourceProvider } from '../../editor/swap-printings'
import { useEditorDefaults, type UseEditorDefaultsResult } from '../../editor/useEditorDefaults'
import type { NamedListRef } from '../../list-view/combined-list'
import { usePricing } from '../../list-view/pricing'
import type { ListType } from '../../list/list-type'
import { listIdentityKey, type ListIdentityKey } from '../../list/list-identity'
import { PromptHostContext, type PromptHost } from '../../ui/prompt-host'
import * as api from './api'
import { createArtFlush } from './card-art'
import { createAdminCommit } from './editor-commit'
import { listInfosToNamedRefs, moveTargetsExcluding, useAdminLists } from './move-targets'
import { createAdminSwapSourceProvider } from './swap-sources'
import { ListWritesContext } from './list-writes'

/** The members of {@link EditorHostConfig} that are optional there and every admin editor supplies. */
type AdminTransport = Required<
  Pick<EditorHostConfig<unknown>, 'commit' | 'flushArt' | 'moveTargets'>
>

/**
 * The host half of the editor config every admin editor passes as it is. None
 * of its members mentions the list's data type, which is why it is taken at
 * `unknown` and spreads into every list type's config.
 */
export type AdminHostConfig = Pick<EditorHostConfig<unknown>, 'currency'> & AdminTransport

/** What the three admin list editors share. */
export type AdminEditorPage = {
  readonly defaults: UseEditorDefaultsResult
  readonly prompts: PromptHost
  /** Sell mode is offered. For rendering. */
  readonly sellOffered: Accessor<boolean>
  readonly selection: PickedSelection
  /** Every list as a share-filter option; one array per change of the lists. */
  readonly shareLists: Accessor<readonly NamedListRef[]>
  /**
   * The swap wizard's sources over the admin's lists (the deck and collection
   * editors pass it). Each call builds a provider: a host calls it once.
   */
  readonly swapSources: () => SwapSourceProvider
  readonly host: AdminHostConfig
}

/** The selection the admin's URL owns, as the page hands it over. */
type AdminSelectionInput = Pick<PickedSelection, 'slug' | 'select'>

/**
 * The admin editor page's backend half for one list type. A hook: it reads
 * context and creates a memo, so a page calls it once, at the top of its body.
 */
export function useAdminEditorPage(
  listType: ListType,
  selection: AdminSelectionInput,
): AdminEditorPage {
  const defaults = useEditorDefaults(listType, 'admin')
  const lists = useAdminLists().lists
  const pricing = usePricing()
  const prompts = useContext(PromptHostContext)
  // Converted once per lists() change, so the array keeps its identity (and
  // the filter menu's option memos stay warm) across re-renders.
  const shareLists = createMemo(() => listInfosToNamedRefs(lists()))
  return {
    defaults,
    prompts,
    sellOffered: pricing.sell.offered,
    selection: {
      kind: 'pick',
      slug: selection.slug,
      select: selection.select,
      lists: () =>
        api.listsOfType(listType, {
          fallback: apiMessage('ui.editor.loadListFailed', { listType }),
        }),
    },
    shareLists,
    swapSources: () => createAdminSwapSourceProvider(lists),
    host: {
      currency: pricing.view.currency,
      commit: createAdminCommit(listType),
      flushArt: createArtFlush(listType),
      moveTargets: (currentSlug) => moveTargetsExcluding(lists(), listType, currentSlug),
    },
  }
}

/** The Labels and Cover Image dialogs' state: which load each is open on, and the adoption of their answers. */
export type MetadataDialogs = {
  /** The load the Cover Image dialog is open on, or null. Reset when another list is selected. */
  readonly imageOpenOn: Accessor<LoadMarker | null>
  /** The load the Labels dialog is open on, or null. Reset when another list is selected. */
  readonly labelsOpenOn: Accessor<LoadMarker | null>
  /** Open the dialog on the load on screen; nothing while none is. */
  readonly openImage: () => void
  readonly openLabels: () => void
  /** Close the dialog if it is open on `load`. */
  readonly closeImage: (load: LoadMarker) => void
  readonly closeLabels: (load: LoadMarker) => void
  /**
   * Adopt what a dialog's write returned (its content hash, and with
   * `setsLabels` the list's new default labels) into `load`. Answers false,
   * adopting nothing, when `load` is not the session's load.
   */
  readonly adopt: (load: LoadMarker, adoption: MetadataAdoption, setsLabels: boolean) => boolean
}

/**
 * The Labels and Cover Image dialogs' state for an admin editor. Each dialog
 * is open on one load and is closed whenever the selection moves, as the
 * editor's own dialogs are; its close and the adoption of its write both name
 * that load, so an answer that arrives later than the gesture that asked
 * applies only to the load it was asked on. Create it after the controller;
 * read the states in JSX. Nothing guards a save in flight: the action bar
 * disables both buttons while one is out.
 */
export function createMetadataDialogs<TData, TCardEntry>(
  editor: UseEditorResult<TData, TCardEntry>,
): MetadataDialogs {
  /** A dialog's open state: the load it is open on, reset to null by each selection. */
  const openOnState = (): Signal<LoadMarker | null> =>
    createSignal<LoadMarker | null>(() => {
      editor.slug()
      return null
    })
  const [imageOpenOn, setImageOpenOn] = openOnState()
  const [labelsOpenOn, setLabelsOpenOn] = openOnState()

  /** Open a dialog on the load on screen; nothing opens while none is. */
  const openOnShown = (setOpenOn: (load: LoadMarker) => void): void => {
    const load = editor.read((state) => state.load)
    if (load === undefined) return
    setOpenOn(load)
  }

  const adopt = (load: LoadMarker, adoption: MetadataAdoption, setsLabels: boolean): boolean => {
    const run = editor.transact((tx) => {
      if (tx.state.load !== load) return false
      tx.adoptMetadata(adoption, setsLabels)
      return true
    })
    return run.kind === 'ran' && run.result
  }

  return {
    imageOpenOn,
    labelsOpenOn,
    openImage: () => openOnShown(setImageOpenOn),
    openLabels: () => openOnShown(setLabelsOpenOn),
    closeImage: (load) => setImageOpenOn((on) => (on === load ? null : on)),
    closeLabels: (load) => setLabelsOpenOn((on) => (on === load ? null : on)),
    adopt,
  }
}

/** What {@link useOpenList} reads of the editor. */
type OpenListEditor = Pick<
  UseEditorResult<unknown, unknown>,
  'slug' | 'writeBlock' | 'rereadFromDisk'
>

/** Make the editor's list visible to the shell's bulk actions while the page is mounted. */
export function useOpenList(listType: ListType, editor: OpenListEditor): void {
  const writes = useContext(ListWritesContext)
  const names = (lists: readonly ListIdentityKey[]): boolean => {
    const slug = editor.slug()
    return slug !== null && lists.includes(listIdentityKey({ listType, slug }))
  }
  // In the body, like the navigation guard: the release must exist before settle.
  onCleanup(
    writes.register({
      blocksWriteTo: (lists) => (names(lists) ? editor.writeBlock() : null),
      changed: (lists) => {
        if (names(lists)) editor.rereadFromDisk()
      },
    }),
  )
}
