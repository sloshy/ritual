import type { SearchProvider, SearchSourceNote } from '../../editor/search-provider'
import { autocompleteCardNames, fetchCardPrintings } from '../card-search'
import type { Accessor } from 'solid-js'
import { isApiActive, type DataConnection } from '../../list-view/api-base'
import type { SessionCache } from '../../list-view/session-cache'
import { t } from '../../i18n/t'

const SCRYFALL_NOTE: SearchSourceNote = {
  segments: (tSegments) =>
    tSegments('ui.addCard.sourceNote', { link: t('ui.addCard.scryfallApi') }),
  linkUrl: 'https://scryfall.com/docs/api/cards/autocomplete',
}

/**
 * The public site's {@link SearchProvider}, used by every list editor's search
 * modal. The underlying card-search module dispatches per call — a live backend
 * answers with the admin editor's term matching over the server's card cache;
 * the static site asks Scryfall directly. Each call reads the connection when it
 * starts. Printings are read through, and recorded into, the app's session
 * cache (`cache`). Both lookups reject when the backend fails.
 *
 * `sourceNote` is a getter so the search UI tracks it reactively: the Scryfall
 * disclosure (whose whole premise is Scryfall's contiguous matching differing
 * from the admin's term matching) applies only while there is no live backend,
 * and reappears if a remote backend degrades mid-session.
 */
export function createSiteSearch(
  connection: Accessor<DataConnection>,
  cache: SessionCache,
): SearchProvider {
  return {
    autocomplete: (query) => autocompleteCardNames(connection(), query),
    printings: (cardName) => fetchCardPrintings(connection(), cache, cardName),
    get sourceNote(): SearchSourceNote | undefined {
      return isApiActive(connection().base) ? undefined : SCRYFALL_NOTE
    },
  }
}
