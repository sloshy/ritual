import { type Accessor, createSignal } from 'solid-js'

export type DialogState = {
  showChanges: Accessor<boolean>
  showDiscard: Accessor<boolean>
  showSearchModal: Accessor<boolean>
  showImport: Accessor<boolean>
  openChanges: () => void
  closeChanges: () => void
  openDiscard: () => void
  closeDiscard: () => void
  openSearchModal: () => void
  closeSearchModal: () => void
  openImport: () => void
  closeImport: () => void
}

/**
 * The editor's own dialogs, each closed whenever `scope` (the selected list)
 * changes: another list starts with every dialog closed, whether or not its
 * host remounts the editor.
 */
export function useDialogState(scope: Accessor<unknown>): DialogState {
  const closed = (): boolean => {
    scope()
    return false
  }
  const [showChanges, setShowChanges] = createSignal(closed)
  const [showDiscard, setShowDiscard] = createSignal(closed)
  const [showSearchModal, setShowSearchModal] = createSignal(closed)
  const [showImport, setShowImport] = createSignal(closed)

  const openChanges = () => setShowChanges(true)
  const closeChanges = () => setShowChanges(false)
  const openDiscard = () => setShowDiscard(true)
  const closeDiscard = () => setShowDiscard(false)
  const openSearchModal = () => setShowSearchModal(true)
  const closeSearchModal = () => setShowSearchModal(false)
  const openImport = () => setShowImport(true)
  const closeImport = () => setShowImport(false)

  return {
    showChanges,
    showDiscard,
    showSearchModal,
    showImport,
    openChanges,
    closeChanges,
    openDiscard,
    closeDiscard,
    openSearchModal,
    closeSearchModal,
    openImport,
    closeImport,
  }
}
