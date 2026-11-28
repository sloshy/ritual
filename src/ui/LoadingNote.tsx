import type { JSX } from '@solidjs/web'

/** Props of {@link LoadingNote}. */
export type LoadingNoteProps = {
  /** The loading text, already worded. */
  children: JSX.Element
}

/** A line of loading text, the admin pages' loading fallback. */
export function LoadingNote(props: LoadingNoteProps): JSX.Element {
  return (
    <p class="text-muted" role="status">
      {props.children}
    </p>
  )
}
