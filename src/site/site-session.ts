import { createContext, createSignal, type Accessor } from 'solid-js'
import type { ResolveListSlug } from '../changes/change-bundle'
import type { ListType } from '../list/list-type'
import type { LoadedListDetail, NamedListRef } from '../list-view/combined-list'
import type { BulkEditBundle } from '../list-view/selection-edit-actions'
import type { CardNavTarget } from './card-nav'
import { resolveKnownListSlug } from './editor/list-slug-resolver'

/**
 * The "View As List" hand-off from the Find page to the Search Results view.
 *
 * The Find page has already loaded every list's detail and matched a subset of
 * cards; rather than re-encode that subset into the URL (it can be hundreds of
 * cards), it hands over the loaded details of the lists that contributed a
 * match plus the global select-keys of the matched cards. The Search Results
 * page rebuilds the cards from these, so prices still react to currency and
 * in-session "Update Prices", and filters to the matched keys.
 */
type SearchResultsData = {
  /** Loaded details of the lists that contributed at least one matched card. */
  readonly loaded: readonly LoadedListDetail[]
  /** Global select-keys of the matched cards (see `CombinedCardData.selectKey`). */
  readonly matchedKeys: ReadonlySet<string>
}

/**
 * The list open in the public editor, so the cross-list navbar's "Remove all
 * selected" and "Move all selected" apply to it live (the rest go to each
 * other list's in-memory edit session).
 */
export type ActiveEditSession = {
  readonly kind: ListType
  readonly slug: string
  readonly bulkEdit: BulkEditBundle
}

/** The pending "scroll to this card" request a list page claims once rendered. */
type CardNavSession = {
  /** The card to scroll to once its list's page has rendered. */
  readonly pending: Accessor<CardNavTarget | null>
  /** Record a card to scroll to; each request is a new target, claimed once. */
  readonly request: (target: CardNavTarget) => void
  /**
   * Claim `target` for scrolling. False when it was already claimed: a claim is
   * by identity, and each request stores its own copy. Not reactive.
   */
  readonly take: (target: CardNavTarget) => boolean
  /** Drop the pending target: its navigation ended somewhere else. */
  readonly clear: () => void
}

/** The list open in the public editor. Read only from handlers, so a plain slot. */
type EditSessionSlot = {
  readonly current: () => ActiveEditSession | null
  /** Install `session`; returns the removal, which only removes it if it is still installed. */
  readonly register: (session: ActiveEditSession) => () => void
}

/**
 * The small pieces of public-site state that outlive a page: each is one
 * signal or one plain slot, so they share one store.
 */
type SiteSession = {
  readonly cardNav: CardNavSession
  /** The Find page's "View As List" hand-off. */
  readonly searchResults: Accessor<SearchResultsData | null>
  readonly showSearchResults: (data: SearchResultsData) => void
  readonly editSession: EditSessionSlot
  /** The slug of a known list named by `ref`, or undefined. */
  readonly resolveListSlug: ResolveListSlug
}

type SiteSessionInputs = {
  /** The lists the app knows, which name the slugs a change bundle stamps onto moves. */
  readonly lists: Accessor<readonly NamedListRef[]>
}

/**
 * Create the site session. The public site creates it inside the boot gate
 * over the index's lists; the admin creates one over no lists for the shared
 * list pages, which read the card navigation and never receive a request.
 *
 * The claimed card-nav target and the installed edit session are plain
 * variables, not signals: both are read only imperatively (an effect's apply,
 * a click handler), and the edit session is installed while an editor mounts.
 */
export function createSiteSession(inputs: SiteSessionInputs): SiteSession {
  const [pending, setPending] = createSignal<CardNavTarget | null>(null)
  let claimed: CardNavTarget | null = null
  const [searchResults, setSearchResults] = createSignal<SearchResultsData | null>(null)
  let installed: ActiveEditSession | null = null
  return {
    cardNav: {
      pending,
      request: (target) => setPending({ ...target }),
      clear: () => setPending(null),
      take: (target) => {
        if (claimed === target) return false
        claimed = target
        return true
      },
    },
    searchResults,
    showSearchResults: (data) => setSearchResults(data),
    editSession: {
      current: () => installed,
      register: (session) => {
        installed = session
        return () => {
          if (installed === session) installed = null
        }
      },
    },
    resolveListSlug: (ref) => resolveKnownListSlug(inputs.lists(), ref),
  }
}

/**
 * The site session. Default-less: the public site provides it inside the boot
 * gate and the admin at its root.
 */
export const SiteSessionContext = createContext<SiteSession>()
