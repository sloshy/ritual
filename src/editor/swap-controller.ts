/**
 * The controller half of the "Swap Printings" wizard, shared by the deck and
 * flat-list controllers: holds the open request, builds it from the live list,
 * and applies the wizard's planned moves as change events, in one transaction
 * bound to the list the wizard opened on.
 */

import { type Accessor, createSignal } from 'solid-js'
import type { CardLabel } from '../card/card-labels'
import type { ListType } from '../list/list-type'
import type { PriceCurrency } from '../pricing/price-currency'
import { listRefKey, type NamedListRef } from '../list-view/combined-list'
import type { SwapMove, SwapSourceProvider, SwapTarget } from './swap-printings'
import { applySwapOps, type SwapOpDeps } from './swap-apply'
import type { Transact, UseEditorResult } from './editor-config'
import { statusMessage } from './editor-status'
import { type SwapScope, buildSwapRequest } from './swap-targets'
import type { SwapPrintingsWizardProps, SwapWizardRequest } from './components/SwapPrintingsWizard'

/** The display settings a host supplies when mounting the wizard. */
export type SwapWizardDisplay = {
  currency: PriceCurrency
}

/** What a list controller contributes to the shared swap logic. */
export type SwapControllerDeps<TData, TCardEntry> = SwapOpDeps<TData, TCardEntry> & {
  editor: UseEditorResult<TData, TCardEntry>
  listType: ListType
  /**
   * The live list as wizard targets (see `deckSwapTargets` / `flatSwapTargets`),
   * under the list's default labels.
   */
  targetsOf: (data: TData, listLabels: readonly CardLabel[] | undefined) => SwapTarget[]
}

/** The swap surface a list controller exposes. */
export type SwapController = {
  /** The open wizard request; null while closed. */
  swapRequest: Accessor<SwapWizardRequest | null>
  /** Open the wizard on every line, or on the lines a selection names (one = single-card entry). */
  openSwapPrintings: (scope: SwapScope) => void
  closeSwapPrintings: () => void
  /**
   * Record and apply the wizard's planned moves as change events, in one
   * transaction: all of them or, when one no longer applies, none.
   */
  applySwapMoves: (moves: SwapMove[]) => void
  /** The list being edited, as the wizard and the planner name it. */
  editedListRef: Accessor<NamedListRef>
  /** Real lists (decks and collections other than the edited one) a displaced copy may be sent to. */
  displacedTargets: Accessor<NamedListRef[]>
  /**
   * The wizard's props for a host to mount, or undefined when the editor was
   * configured without a source provider (no wizard is offered then).
   */
  swapWizardProps: (display: SwapWizardDisplay) => SwapPrintingsWizardProps | undefined
}

export function createSwapController<TData, TCardEntry>(
  deps: SwapControllerDeps<TData, TCardEntry>,
): SwapController {
  const { editor } = deps
  // Closed whenever another list is selected.
  const [swapRequest, setSwapRequest] = createSignal<SwapWizardRequest | null>(() => {
    editor.slug()
    return null
  })
  // The wizard's apply answers long after it opened: bound to the list it
  // opened on.
  let swapTransact: Transact<TData, TCardEntry> | null = null

  const editedListRef = (): NamedListRef => {
    const slug = editor.slug() ?? ''
    return {
      type: deps.listType,
      slug,
      name: editor.list().find((item) => item.slug === slug)?.name ?? slug,
    }
  }

  /**
   * The configured provider with the edited list filtered out of its `lists()`
   * — the controller does the exclusion because only it knows which list is
   * open (the admin editor switches lists without remounting). Built once: the
   * config is fixed for the editor's life, and a stable object keeps the
   * wizard from treating every render as a new provider.
   */
  const raw = editor.swapSources()
  const provider: SwapSourceProvider | undefined = raw && {
    lists: () => {
      const editedKey = listRefKey(editedListRef())
      return raw.lists().filter((ref) => listRefKey(ref) !== editedKey)
    },
    load: raw.load,
    printings: raw.printings,
  }

  const displacedTargets = (): NamedListRef[] =>
    (provider?.lists() ?? []).filter((ref) => ref.type !== 'wanted')

  const openSwapPrintings = (scope: SwapScope): void => {
    // No provider, no wizard mounted: a request nothing renders could never be closed.
    if (!provider) return
    const targets = editor.read((state) => deps.targetsOf(state.data, state.listLabels))
    if (targets === undefined) return
    const transact = editor.boundTransact()
    if (transact === null) return
    swapTransact = transact
    setSwapRequest(buildSwapRequest(targets, scope))
  }

  const closeSwapPrintings = (): void => {
    swapTransact = null
    setSwapRequest(null)
  }

  const applySwapMoves = (moves: SwapMove[]): void => {
    const transact = swapTransact
    if (transact === null) return
    const run = transact((tx) => applySwapOps(tx, moves, deps), { keep: (whole) => whole })
    if (run.kind === 'ran' && !run.result) {
      editor.raise(statusMessage('ui.editor.swapNotApplied'))
    }
  }

  // Getters, not eager reads: the hosts hand this object to `EditorShell`,
  // where `<Show>` memoizes it and the wizard reads the props lazily — so a
  // prop subscribes its reader only to what it actually reads, rather than to
  // every signal this builder touched (the request, the slug, the list names).
  const swapWizardProps = (display: SwapWizardDisplay): SwapPrintingsWizardProps | undefined => {
    if (!provider) return undefined
    return {
      get request() {
        return swapRequest()
      },
      onClose: closeSwapPrintings,
      onApply: applySwapMoves,
      provider,
      get editedRef() {
        return editedListRef()
      },
      displacedTargets,
      currency: display.currency,
    }
  }

  return {
    swapRequest,
    openSwapPrintings,
    closeSwapPrintings,
    applySwapMoves,
    editedListRef,
    displacedTargets,
    swapWizardProps,
  }
}
