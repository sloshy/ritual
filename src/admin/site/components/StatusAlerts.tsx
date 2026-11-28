import type { Component } from 'solid-js'
import { Show } from 'solid-js'
import type { ApiActionMessage } from '../../../api/result'
import { useApiText } from '../api-text'

interface StatusAlertsProps {
  /** Held unrendered (or already a string), and rendered here so a language switch relabels it. */
  status: ApiActionMessage | null
  error: ApiActionMessage | null
}

export const StatusAlerts: Component<StatusAlertsProps> = (props) => {
  const text = useApiText()
  return (
    <>
      <Show when={props.status}>
        <div class="alert alert-success">{text(props.status)}</div>
      </Show>
      <Show when={props.error}>
        <div class="alert alert-error">{text(props.error)}</div>
      </Show>
    </>
  )
}
