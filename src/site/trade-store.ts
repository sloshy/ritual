import { createContext, createSignal, onCleanup, type Accessor, type Setter } from 'solid-js'
import type { TradeCardEntry } from '../list/site-data'
import type { PromptHost } from '../ui/prompt-host'
import type { TradeSearchEntry } from './trade-entries'
import { addTradeEntry, canAddMore, isAlreadyInList } from './trade-board'
import { confirmKeepAdd } from './keep-trade-prompt'

/** A column of the board: `left` offers, `right` receives. */
export type TradeSideName = 'left' | 'right'

/** One column of the trade board. */
export type TradeSide = {
  cards: Accessor<readonly TradeCardEntry[]>
  setCards: Setter<readonly TradeCardEntry[]>
  /** Add one copy of `entry`, or increment its row. Returns whether anything changed. */
  add: (entry: TradeSearchEntry) => boolean
  /** Whether one more copy of `entry` fits on this side. */
  canAddMore: (entry: TradeSearchEntry) => boolean
  /** Whether `entry` (or a copy sharing its source card IDs) is already on this side. */
  has: (entry: TradeSearchEntry) => boolean
}

/** The "added to trade" toast: the card and its thumbnail; `id` tells two toasts of one card apart. */
type TradeToast = { name: string; imageUrl: string | null; id: number }

/** The public site's trade board, which lives for the whole visit. Indexed by {@link TradeSideName}. */
export type TradeBoard = Record<TradeSideName, TradeSide> & {
  /**
   * `left.add` behind the "To keep" confirmation: a keep-labeled entry raises
   * the one-time dialog first (see `keep-trade-prompt.ts`) and resolves false
   * without adding when the user declines. Unlabeled entries, and every add
   * after the dialog has been acknowledged, resolve at once. A shared trade
   * link writes the sides directly and never prompts.
   */
  addToLeftGuarded: (entry: TradeSearchEntry) => Promise<boolean>
  toast: Accessor<TradeToast | null>
  /** Show the toast for 2.5 s, replacing one already showing. */
  showToast: (name: string, imageUrl: string | null) => void
  /**
   * Record `params` as the shared link applied to the board. Answers true
   * when it differs from the last one recorded, so a link is applied once
   * however often the trade page mounts with it in the address bar.
   */
  claimLink: (params: string) => boolean
  /** Forget the applied link (Reset), so opening it again applies it again. */
  releaseLink: () => void
}

/** How long the "added to trade" toast stays up. */
const TOAST_MS = 2500

function createTradeSide(): TradeSide {
  const [cards, setCards] = createSignal<readonly TradeCardEntry[]>([])
  return {
    cards,
    setCards,
    add: (entry) => {
      // The updater sees writes made earlier in the same frame, so a run of
      // adds (a bulk add of several copies) counts each one.
      let added = false
      setCards((prev) => {
        const result = addTradeEntry(prev, entry)
        added = result.added
        return result.cards
      })
      return added
    },
    canAddMore: (entry) => canAddMore(cards(), entry),
    has: (entry) => isAlreadyInList(cards(), entry),
  }
}

/**
 * The trade board, created once per app in its providers, so the board
 * survives navigation within the tab. The admin creates one too because it
 * renders the shared list pages, which read it at setup; it never offers trade.
 */
export function createTradeBoard(prompts: PromptHost): TradeBoard {
  const left = createTradeSide()
  const right = createTradeSide()
  const [toast, setToast] = createSignal<TradeToast | null>(null)
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  let toastId = 0
  onCleanup(() => clearTimeout(toastTimer))

  const showToast = (name: string, imageUrl: string | null): void => {
    clearTimeout(toastTimer)
    setToast({ name, imageUrl, id: ++toastId })
    toastTimer = setTimeout(() => {
      toastTimer = undefined
      setToast(null)
    }, TOAST_MS)
  }

  const addToLeftGuarded = async (entry: TradeSearchEntry): Promise<boolean> => {
    if (!(await confirmKeepAdd(prompts, entry.name, entry.labels))) return false
    return left.add(entry)
  }

  // The last shared link applied: plain state, read and written by handlers only.
  let appliedLink: string | null = null
  const claimLink = (params: string): boolean => {
    if (params === appliedLink) return false
    appliedLink = params
    return true
  }
  const releaseLink = (): void => {
    appliedLink = null
  }

  return { left, right, addToLeftGuarded, toast, showToast, claimLink, releaseLink }
}

export const TradeBoardContext = createContext<TradeBoard>()
