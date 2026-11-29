import { createStore } from 'solid-js'
import type { EditorStatusMessage } from './editor-status'

export type EditorStatus = {
  loading: boolean
  error: EditorStatusMessage | null
  saving: boolean
  saveStatus: EditorStatusMessage | null
}

const initialStatus: EditorStatus = {
  loading: false,
  error: null,
  saving: false,
  saveStatus: null,
}

export type EditorStatusActions = {
  loadStart: () => void
  loadSuccess: () => void
  loadError: (error: EditorStatusMessage) => void
  saveStart: () => void
  saveSuccess: (message: EditorStatusMessage) => void
  saveError: (error: EditorStatusMessage) => void
  /** End the saving state without a message: the answer belongs to a list no longer on screen. */
  saveAbandoned: () => void
  setError: (error: EditorStatusMessage) => void
}

export function useEditorStatus(): [EditorStatus, EditorStatusActions] {
  const [state, setState] = createStore<EditorStatus>({ ...initialStatus })

  const actions: EditorStatusActions = {
    loadStart: () =>
      setState((s) => {
        s.loading = true
        s.error = null
        s.saveStatus = null
      }),
    loadSuccess: () =>
      setState((s) => {
        s.loading = false
      }),
    loadError: (error) =>
      setState((s) => {
        s.loading = false
        s.error = error
      }),
    // A new attempt invalidates the last one's error — including one raised
    // after a save landed (a failed custom-art write), which otherwise sits on
    // screen forever because nothing else clears `error`.
    saveStart: () =>
      setState((s) => {
        s.saving = true
        s.error = null
        s.saveStatus = null
      }),
    saveSuccess: (message) =>
      setState((s) => {
        s.saving = false
        s.saveStatus = message
      }),
    saveError: (error) =>
      setState((s) => {
        s.saving = false
        s.error = error
      }),
    saveAbandoned: () =>
      setState((s) => {
        s.saving = false
      }),
    setError: (error) =>
      setState((s) => {
        s.error = error
      }),
  }

  return [state, actions]
}
