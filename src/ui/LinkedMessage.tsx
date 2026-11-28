import type { JSX } from '@solidjs/web'
import { For, Show } from 'solid-js'
import { isParamSegment, type MessageSegment } from '../i18n/types'

type LinkedMessageProps = {
  /** The rendered message, from `tSegments`. Pass the call itself so a locale change re-renders it. */
  segments: MessageSegment[]
  /** The parameters that are links, by name; any other parameter renders as text. */
  hrefs: Readonly<Record<string, string | undefined>>
}

/**
 * A translated message whose parameters are links to other sites. Segments,
 * not concatenation: a link sits mid-sentence and a translator must be free to
 * move it. A component rather than a helper so its props stay getters, which
 * `<For>` reads inside its own tracked scope wherever this is placed. Links
 * open in a new tab, so following one never discards in-page state such as an
 * unsaved edit session.
 */
export function LinkedMessage(props: LinkedMessageProps): JSX.Element {
  /** The link a segment renders as, when it is a parameter with one. */
  const hrefOf = (segment: MessageSegment): string | undefined =>
    isParamSegment(segment) ? props.hrefs[segment.name] : undefined
  return (
    <For each={props.segments} keyed={false}>
      {(segment) => (
        <Show when={hrefOf(segment())} fallback={segment().value}>
          {(href) => (
            <a href={href()} target="_blank" rel="noopener noreferrer">
              {segment().value}
            </a>
          )}
        </Show>
      )}
    </For>
  )
}
