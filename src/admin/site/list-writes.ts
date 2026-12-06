/**
 * The list views mounted now, as the shell's bulk actions see them: a write
 * the header makes to a list's file asks first whether a view will not have
 * it written from outside, and tells the views once the request was sent.
 */

import { createContext } from 'solid-js'
import type { ListIdentityKey } from '../../list/list-identity'
import type { ListWriteBlock } from '../../editor/editor-config'

/** A mounted surface that shows lists the server holds, as the shell's bulk actions see it. */
export type OpenListView = {
  /** Why a write to any of `lists` must wait, or null when it may go ahead. */
  readonly blocksWriteTo: (lists: readonly ListIdentityKey[]) => ListWriteBlock | null
  /** The files of `lists` were written from outside the view: show them as they are now. */
  readonly changed: (lists: readonly ListIdentityKey[]) => void
}

/**
 * The views mounted now, answering as one: the first block a view answers,
 * `'saving'` before `'unsaved'`. Plain closure state: read and called only
 * from handlers and promise continuations.
 */
export type ListWrites = OpenListView & {
  /** Add `view` while its component is mounted; returns the removal. */
  readonly register: (view: OpenListView) => () => void
}

export function createListWrites(): ListWrites {
  const views = new Set<OpenListView>()
  return {
    register: (view) => {
      views.add(view)
      return () => {
        views.delete(view)
      }
    },
    blocksWriteTo: (lists) => {
      let block: ListWriteBlock | null = null
      for (const view of views) {
        const answer = view.blocksWriteTo(lists)
        if (answer === 'saving') return answer
        block ??= answer
      }
      return block
    },
    changed: (lists) => {
      for (const view of [...views]) view.changed(lists)
    },
  }
}

export const ListWritesContext = createContext<ListWrites>()
