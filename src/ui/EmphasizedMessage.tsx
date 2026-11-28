import type { JSX } from '@solidjs/web'
import { For, Show } from 'solid-js'
import { isParamSegment, type MessageSegment } from '../i18n/types'

type EmphasizedMessageProps = {
  /** The rendered message, from `tSegments`. Pass the call itself so a locale change re-renders it. */
  segments: readonly MessageSegment[]
  /** The parameter rendered in bold; every parameter when omitted. */
  param?: string
}

/**
 * A translated message whose parameter is emphasized mid-sentence. Segments,
 * not a split sentence, so a translator is free to move the emphasized part.
 */
export function EmphasizedMessage(props: EmphasizedMessageProps): JSX.Element {
  return (
    <For each={props.segments} keyed={false}>
      {(segment) => (
        <Show when={isParamSegment(segment(), props.param)} fallback={segment().value}>
          <strong>{segment().value}</strong>
        </Show>
      )}
    </For>
  )
}
