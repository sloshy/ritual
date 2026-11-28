import type { SearchProvider, SearchSourceNote } from '../../editor/search-provider'
import { autocompleteCardNames, fetchCardPrintings } from '../card-search'
import { apiActive } from '../../list-view/api-base'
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
 * the static site asks Scryfall directly. Printings are read through, and
 * recorded into, the app's session cache (`cache`).
 *
 * `sourceNote` is a getter so the search UI tracks it reactively: the Scryfall
 * disclosure (whose whole premise is Scryfall's contiguous matching differing
 * from the admin's term matching) applies only while there is no live backend,
 * and reappears if a remote backend degrades mid-session.
 */
export function createSiteSearch(cache: SessionCache): SearchProvider {
  return {
    autocomplete: (query) => autocompleteCardNames(query),
    printings: (cardName) => fetchCardPrintings(cache, cardName),
    get sourceNote(): SearchSourceNote | undefined {
      return apiActive() ? undefined : SCRYFALL_NOTE
    },
  }
}
