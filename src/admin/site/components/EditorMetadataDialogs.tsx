import type { JSX } from '@solidjs/web'
import { createSignal, Show } from 'solid-js'
import { supportsAnyLabels } from '../../../card/card-labels'
import type { UseEditorResult } from '../../../editor/editor-config'
import type { LoadMarker } from '../../../editor/editor-model'
import type { ListImageRef } from '../../../list/list-image'
import type { ListType } from '../../../list/list-type'
import type { MetadataDialogs } from '../editor-page'
import type { ListImageCardOption } from '../list-image-cards'
import { ListImageModal } from './ListImageModal'
import { ListLabelsModal } from './ListLabelsModal'

/** What the dialogs read of the editor. */
type MetadataEditor = Pick<
  UseEditorResult<unknown, unknown>,
  'slug' | 'contentHash' | 'listLabels' | 'shown'
>

type EditorMetadataDialogsProps = {
  listType: ListType
  editor: MetadataEditor
  dialogs: MetadataDialogs
  /** The load's cover. */
  image: ListImageRef | undefined
  /** The cards a cover may point at, from the load. */
  imageCards: readonly ListImageCardOption[]
}

/** {@link EditorMetadataDialogsProps} for the dialogs of one load. */
type LoadedMetadataDialogsProps = EditorMetadataDialogsProps & {
  /** The load these dialogs belong to. */
  load: LoadMarker
}

/**
 * The admin editors' front-matter dialogs, for the shell's `overlays` slot
 * (under the editor's boundary). One instance per load: an answer that arrives
 * after the list was left or re-read names a load that is no longer the
 * session's and is refused, and its close cannot close a dialog opened since.
 */
export function EditorMetadataDialogs(props: EditorMetadataDialogsProps): JSX.Element {
  return (
    <Show when={props.editor.shown()} keyed>
      {(load) => (
        <LoadedMetadataDialogs
          load={load}
          listType={props.listType}
          editor={props.editor}
          dialogs={props.dialogs}
          image={props.image}
          imageCards={props.imageCards}
        />
      )}
    </Show>
  )
}

/** The dialogs of one load: each opens only while it is open on this load, and names it on close and adoption. */
function LoadedMetadataDialogs(props: LoadedMetadataDialogsProps): JSX.Element {
  // The list's cover image: reset by each load, and written by the Cover
  // Image dialog's save once it is adopted (front matter is not part of the
  // card-change pipeline). Its default labels are the session's
  // (`editor.listLabels`).
  const [cover, setCover] = createSignal(() => props.image)
  return (
    <>
      <ListImageModal
        open={props.dialogs.imageOpenOn() === props.load}
        onClose={() => props.dialogs.closeImage(props.load)}
        type={props.listType}
        slug={props.editor.slug()}
        image={cover()}
        cards={props.imageCards}
        contentHash={props.editor.contentHash()}
        onSaved={(image, contentHash) => {
          if (props.dialogs.adopt(props.load, { contentHash }, false)) setCover(image)
        }}
      />
      {/* Mounted where the list type carries labels at all (wanted lists do
          not), the same rule the label vocabulary applies everywhere. */}
      <Show when={supportsAnyLabels(props.listType)}>
        <ListLabelsModal
          open={props.dialogs.labelsOpenOn() === props.load}
          onClose={() => props.dialogs.closeLabels(props.load)}
          type={props.listType}
          slug={props.editor.slug()}
          labels={props.editor.listLabels()}
          contentHash={props.editor.contentHash()}
          onSaved={(labels, contentHash) =>
            void props.dialogs.adopt(props.load, { contentHash, labels }, true)
          }
        />
      </Show>
    </>
  )
}
