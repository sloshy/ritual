/**
 * The shape the flat-list editors (collections and wanted lists) rely on of
 * an entry, and the printing a list type logs for one. Plain types: the
 * gestures, the model ops and the controller share them.
 */

import type { Finish, Condition } from '../card/finish-condition'
import type { LabelOverride } from '../card/card-labels'
import type { CardLanguage } from '../card/card-language'
import type { CardTag } from '../card/card-tags'
import type { EditorConfig, ListEditorKind } from './editor-config'

/** Minimal flat-list entry shape the shared controller and context menu rely on. */
export type FlatEntry = {
  name: string
  cardId?: number
  fileOrder?: number
  section: string
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The line's language token, when present. Absent means `en`. */
  language?: CardLanguage
  /** The line's label override, where the list type carries labels. */
  labels?: LabelOverride
  /** The line's `#tag` tokens in canonical form; absent when it carries none. */
  tags?: CardTag[]
  note?: string
}

/** The printing fields logged when a flat entry is added or removed. */
export type FlatPrinting = {
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The copy's language. Omitted means English (the bare-line default). */
  language?: CardLanguage
}

/** The printing fields a list type logs when one of its entries is added or removed. */
export type FlatPrintingOf<E extends FlatEntry> = (entry: E) => FlatPrinting

/** A flat list type's contribution to its editor: the shared kind, its reducer, and the printing its add and remove events log. */
export type FlatEditorKind<E extends FlatEntry> = ListEditorKind<E[]> &
  Readonly<Pick<EditorConfig<E[]>, 'applyChange'>> & {
    readonly printingOf: FlatPrintingOf<E>
  }
