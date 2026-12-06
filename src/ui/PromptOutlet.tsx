import type { JSX } from '@solidjs/web'
import { Show, useContext } from 'solid-js'
import { PromptHostContext, type PromptKey } from './prompt-host'

type PromptOutletProps<T> = {
  /** The dialog this outlet renders. The app's host must offer it. */
  prompt: PromptKey<T>
  /** The dialog for one request, and the function that dismisses it. */
  children: (request: T, close: () => void) => JSX.Element
}

/**
 * Where an app root renders one prompt-host dialog: mounted while its key has a
 * request, unmounted when it has none.
 *
 * Keyed on the request: a request that replaces another of the same key within
 * one flush mounts a fresh dialog, so nothing a dialog seeded from the last
 * request (a typed filter, a picked printing, a form's initial value) survives
 * into the next one.
 *
 * A dialog's close dismisses its own request only: a dialog unmounted with
 * work still out (its opener was dismissed) may close when that work answers,
 * and must not shut a later dialog of the same key.
 */
export function PromptOutlet<T>(props: PromptOutletProps<T>): JSX.Element {
  const prompts = useContext(PromptHostContext)
  return (
    <Show when={prompts.pending(props.prompt)} keyed>
      {(request) => (
        <OutletRequest prompt={props.prompt} request={request} render={props.children} />
      )}
    </Show>
  )
}

type OutletRequestProps<T> = {
  prompt: PromptKey<T>
  /** The request this mount renders: one per mount (the outlet is keyed on it). */
  request: T
  render: PromptOutletProps<T>['children']
}

/** One request's dialog, with a close that dismisses that request only. */
function OutletRequest<T>(props: OutletRequestProps<T>): JSX.Element {
  const prompts = useContext(PromptHostContext)
  const close = (): void => void prompts.closeRequest(props.prompt, props.request)
  return <>{props.render(props.request, close)}</>
}
