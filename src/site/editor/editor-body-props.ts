/**
 * The props the three editor bodies share (deck, collection, wanted list),
 * and the ones the two flat bodies add. Each body renders its editor shell
 * itself.
 */

import type { EditorShellProps } from '../../editor/components/EditorShell'
import type { FlatListController } from '../../editor/flat-list-controller'
import type { FlatEntry } from '../../editor/flat-entry'
import type { SearchProvider } from '../../editor/search-provider'
import type { UseEditorDefaultsResult } from '../../editor/useEditorDefaults'
import type { CardContextInfo } from '../../list-view/card-context'
import type { NamedListRef } from '../../list-view/combined-list'
import type { SellModeProps } from '../../list-view/sell-mode'

/**
 * The props every editor body takes identically, each forwarded to the editor
 * shell or to the page underneath.
 */
export type EditorBodyCommonProps = SellModeProps &
  Pick<EditorShellProps<unknown, unknown>, 'overlays'> & {
    defaults: UseEditorDefaultsResult
    search: SearchProvider
    useScryfallImgUrls: boolean
    /** Hide the action bar's Save button (the public editor exports instead). */
    showSave?: boolean
    /** Hide the action bar's Discard button (the public editor discards from its edit row). */
    showDiscard?: boolean
    /** Enable the admin-only import-changes button + dialog. */
    enableImport?: boolean
    /** Forwarded to the page: the public editor keeps the centered container width. */
    fullWidth?: boolean
    /** Forwarded to the page: show the public "Update Prices" toolbar button + staleness. */
    enablePriceRefresh?: boolean
    /** Forwarded to the page: offer "Add to Trade" in the multi-select menu (public site only). */
    enableTrade?: boolean
    /** Open the custom-art dialog for a card (admin editor only — needs the authed art route). */
    onSetCustomArt?: (target: CardContextInfo) => void
    /** Open the cover-image editor (admin editor only — needs the authed metadata route). */
    onEditImage?: () => void
    /** Every list, for the toolbar's share filters (the page drops itself). */
    shareLists?: readonly NamedListRef[]
  }

/** The props the collection and wanted-list editor bodies take identically. */
export type FlatEditorBodyCommonProps<E extends FlatEntry> = EditorBodyCommonProps & {
  ctrl: FlatListController<E>
  /** Display name for the list page header. */
  name: string
  /** Forwarded to the page: the list's front-matter blurb. */
  description?: string
}
