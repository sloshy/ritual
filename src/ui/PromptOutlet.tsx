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
 */
export function PromptOutlet<T>(props: PromptOutletProps<T>): JSX.Element {
  const prompts = useContext(PromptHostContext)
  const close = (): void => prompts.close(props.prompt)
  return (
    <Show when={prompts.pending(props.prompt)} keyed>
      {(request) => props.children(request, close)}
    </Show>
  )
}
