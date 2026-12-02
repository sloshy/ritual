/**
 * The props the collection and wanted-list editor bodies share. Each body
 * renders the flat-list editor shell itself, spreading its own props.
 */

import type {
  FlatListController,
  FlatListEditorShellProps,
} from '../../editor/flat-list-controller'
import type { FlatEntry } from '../../editor/flat-entry'
import type { SearchProvider } from '../../editor/search-provider'
import type { UseEditorDefaultsResult } from '../../editor/useEditorDefaults'
import type { CardContextInfo } from '../../list-view/card-context'
import type { NamedListRef } from '../../list-view/combined-list'
import type { SellModeProps } from '../../list-view/sell-mode'

/**
 * The props the collection and wanted-list editor bodies take identically, each
 * forwarded to the flat-list editor shell or to the page underneath.
 */
export type FlatEditorBodyCommonProps<E extends FlatEntry> = SellModeProps &
  Pick<FlatListEditorShellProps<E>, 'overlays'> & {
    ctrl: FlatListController<E>
    defaults: UseEditorDefaultsResult
    search: SearchProvider
    useScryfallImgUrls: boolean
    /** Display name for the list page header. */
    name: string
    /** Forwarded to the page: the list's front-matter blurb. */
    description?: string
    showSave?: boolean
    showDiscard?: boolean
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
