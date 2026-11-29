import type { Component } from 'solid-js'
import {
  createDeferred,
  createEffect,
  createMemo,
  createSignal,
  isPending,
  onSettled,
  For,
  Match,
  Show,
  Switch,
  useContext,
} from 'solid-js'
import { activeCurrency, activeStore, pricesEnabled } from '../list-view/price-view'
import { TotalPrice } from './TotalPrice'
import { resolveCardThumbnailUrl } from '../card/image-sources'
import { scoreMatch } from './quick-switch-search'
import type { CardCandidate } from './quick-switch-candidates'
import { buildCandidates, cardNameKey, totalQuantityByName } from './quick-switch-candidates'
import { fetchListDetails } from '../list-view/list-detail'
import { SessionCacheContext } from '../list-view/session-cache'
import { SiteBackendContext } from './site-backend'
import { SiteDataContext } from './site-data'
import {
  getSummaryEstimatedPriceCount,
  getSummaryMissingPriceCount,
  getSummaryTotalPrice,
} from '../pricing/price-summary'
import { getDeckCountLabel } from '../list/deck-format'
import { listHref, type LoadedListDetail } from '../list-view/combined-list'
import type { MessageKey } from '../i18n/messages/en'
import { useI18n } from '../ui/i18n'
import { KeyChips, type KeyHint } from '../ui/KeyHints'
import type { TranslateFn } from '../i18n/t'
import { printingLabel } from '../card/card-line-tail'
import type { ListType } from '../list/list-type'

/** The footer's keyboard affordances; key names stay English (owner decision). */
const QUICK_SWITCH_KEYS: readonly KeyHint[] = [
  { keys: ['↑', '↓'], label: 'site.quickSwitch.navigate' },
  { keys: ['Enter'], label: 'site.quickSwitch.open' },
  { keys: ['Esc'], label: 'site.quickSwitch.close' },
]

type ListEntry = {
  kind: 'list'
  /** The row's identity in the results, stable while the query changes. */
  key: string
  listKind: ListType
  href: string
  image: string
  name: string
  subtitle?: string
  label: string
  labelSuffix?: string
  total: number
  missing: number
  /** Whether {@link total} is an estimate (see `getSummaryEstimatedPriceCount`). */
  estimated: boolean
}

type CommanderEntry = {
  kind: 'commander'
  /** The row's identity in the results, stable while the query changes. */
  key: string
  href: string
  image: string
  commanderName: string
  deckName: string
}

type CardEntry = {
  kind: 'card'
  /** The row's identity in the results, stable while the query changes. */
  key: string
  href: string
  image: string
  cardName: string
  parentKind: ListType
  parentName: string
  /** Total copies of this card in the parent list, across all its printings. */
  quantity: number
}

type PrintingEntry = {
  kind: 'printing'
  /** The row's identity in the results, stable while the query changes. */
  key: string
  href: string
  image: string
  setCollectorDisplay: string
  cardName?: string
  parentKind: ListType
  parentName: string
  /** Copies of this exact printing in the parent list. */
  quantity: number
}

type QuickSwitchEntry = ListEntry | CommanderEntry | CardEntry | PrintingEntry

type Scored<T> = { entry: T; score: number }

type LoadedDetail = {
  kind: ListType
  slug: string
  listName: string
  candidates: readonly CardCandidate[]
  /** Total copies per `cardNameKey` — fixed once the detail loads, so the keystroke path never rebuilds it. */
  totalsByName: ReadonlyMap<string, number>
}

/**
 * No list details: before the dialog is first opened, while the first download
 * is out, on a site with no lists, and when the download fails as a whole.
 */
const NO_DETAILS: readonly LoadedDetail[] = Object.freeze([])

function toLoadedDetail(loaded: LoadedListDetail): LoadedDetail {
  const candidates = buildCandidates(loaded.detail)
  return {
    kind: loaded.kind,
    slug: loaded.ref.slug,
    listName: loaded.name,
    candidates,
    totalsByName: totalQuantityByName(candidates),
  }
}

function topScored<T>(items: Scored<T>[], limit: number): T[] {
  items.sort((a, b) => b.score - a.score)
  return items.slice(0, limit).map((s) => s.entry)
}

interface QuickSwitchProps {
  open: boolean
  onClose: () => void
}

/**
 * The kind badge on a result row, and the sentence naming the list a card was
 * found in — both as message *keys*, since these tables are built once at
 * import and would otherwise pin the dialog to the boot-time language.
 *
 * Each list kind carries its whole sentence: a noun spliced into a preposition
 * phrase does not survive translation (the preposition, the article and the
 * noun's case all move together).
 */
const KIND_LABEL = {
  deck: 'site.quickSwitch.kindDeck',
  collection: 'site.quickSwitch.kindCollection',
  wanted: 'site.quickSwitch.kindWanted',
  commander: 'site.quickSwitch.kindCommander',
  card: 'site.quickSwitch.kindCard',
  printing: 'site.quickSwitch.kindPrinting',
} as const satisfies Record<ListType | 'commander' | 'card' | 'printing', MessageKey>

const KIND_PARENT_MESSAGE = {
  deck: 'site.quickSwitch.inDeck',
  collection: 'site.quickSwitch.inCollection',
  wanted: 'site.quickSwitch.inWanted',
} as const satisfies Record<ListType, MessageKey>

const MAX_LIST_RESULTS = 8
const MAX_COMMANDER_RESULTS = 6
const MAX_CARD_RESULTS = 12
const MAX_PRINTING_RESULTS = 12

function entryKindLabel(entry: QuickSwitchEntry, t: TranslateFn): string {
  if (entry.kind === 'list') return t(KIND_LABEL[entry.listKind])
  return t(KIND_LABEL[entry.kind])
}

function entryPrimary(entry: QuickSwitchEntry): string {
  if (entry.kind === 'list') return entry.name
  if (entry.kind === 'commander') return entry.commanderName
  if (entry.kind === 'card') return entry.cardName
  return entry.setCollectorDisplay
}

function entrySubtitle(entry: QuickSwitchEntry, t: TranslateFn): string | undefined {
  if (entry.kind === 'list') return entry.subtitle
  if (entry.kind === 'commander') {
    return t(KIND_PARENT_MESSAGE.deck, { name: entry.deckName })
  }
  return t(KIND_PARENT_MESSAGE[entry.parentKind], { name: entry.parentName })
}

type QuickSwitchRowProps = {
  entry: QuickSwitchEntry
  /** Whether the row is the highlighted one. */
  active: boolean
  onHover: () => void
  onPick: () => void
}

function asListEntry(entry: QuickSwitchEntry): ListEntry | undefined {
  return entry.kind === 'list' ? entry : undefined
}

function asCountedEntry(entry: QuickSwitchEntry): CardEntry | PrintingEntry | undefined {
  return entry.kind === 'card' || entry.kind === 'printing' ? entry : undefined
}

/** The card name beside a printing row's set and number, when it has one. */
function printingCardName(entry: QuickSwitchEntry): string | undefined {
  return entry.kind === 'printing' ? entry.cardName : undefined
}

/** One result row. */
const QuickSwitchRow: Component<QuickSwitchRowProps> = (props) => {
  const { t } = useI18n()
  return (
    <button
      type="button"
      class={['quick-switch-row', { 'quick-switch-row-active': props.active }]}
      onMouseEnter={() => props.onHover()}
      onClick={() => props.onPick()}
    >
      <div class="quick-switch-thumb">
        <Show when={props.entry.image} fallback={<div class="quick-switch-thumb-empty" />}>
          {(image) => <img src={image()} alt="" loading="lazy" />}
        </Show>
      </div>
      <div class="quick-switch-row-main">
        <div class="quick-switch-row-title">
          <span class="quick-switch-row-kind">{entryKindLabel(props.entry, t)}</span>
          <span class="quick-switch-row-name">{entryPrimary(props.entry)}</span>
          <Show when={printingCardName(props.entry)}>
            {(cardName) => <span class="quick-switch-row-name-aux">{cardName()}</span>}
          </Show>
        </div>
        {/* Called inside JSX (not hoisted to a const) so the locale read inside
            stays inside a render effect and the row relabels on a language switch. */}
        <Show when={entrySubtitle(props.entry, t)}>
          {(subtitle) => <div class="quick-switch-row-subtitle">{subtitle()}</div>}
        </Show>
      </div>
      <Switch>
        <Match when={asListEntry(props.entry)}>
          {(list) => (
            <div class="quick-switch-row-meta">
              <span class="quick-switch-row-count">
                <span>{list().label}</span>
                <Show when={list().labelSuffix}>
                  {(suffix) => <span class="quick-switch-row-count-suffix">{suffix()}</span>}
                </Show>
              </span>
              <Show when={pricesEnabled()}>
                <span class="quick-switch-row-price">
                  <TotalPrice
                    amount={list().total}
                    currency={activeCurrency()}
                    missing={list().missing}
                    estimated={list().estimated}
                  />
                </span>
              </Show>
            </div>
          )}
        </Match>
        <Match when={asCountedEntry(props.entry)}>
          {(counted) => (
            <div class="quick-switch-row-meta">
              <span class="quick-switch-row-qty">
                {t('site.quickSwitch.quantity', { count: counted().quantity })}
              </span>
            </div>
          )}
        </Match>
      </Switch>
    </button>
  )
}

export const QuickSwitch: Component<QuickSwitchProps> = (props) => {
  const { t, locale } = useI18n()
  const site = useContext(SiteDataContext)
  const backend = useContext(SiteBackendContext)
  const sessionCache = useContext(SessionCacheContext)
  const opened = createMemo(() => props.open)
  // Opening the dialog starts a fresh query.
  const [query, setQuery] = createSignal<string>((prev) => (opened() ? '' : (prev ?? '')))
  let inputEl: HTMLInputElement | undefined
  let listEl: HTMLDivElement | undefined

  // The lists' details download the first time the dialog opens, and again
  // when the site's lists or the connection change. Deferred, so opening the
  // dialog is never held: list and commander rows are searchable at once, card
  // and printing rows join when the details land. The loader cannot reject (a
  // deferred source must not): `fetchListDetails` without an abort signal logs
  // and skips a list that fails, and the chain ends in a catch that answers none.
  // The component is constructed closed, so the source answers its construction
  // pass synchronously (`NO_DETAILS`): that is what makes `isPending` report the
  // first download.
  const everOpened = createMemo((prev: boolean = false) => prev || opened())
  const details = createDeferred(
    (): readonly LoadedDetail[] | Promise<readonly LoadedDetail[]> => {
      const connection = backend.connection()
      const lists = site.lists()
      if (!everOpened() || lists.length === 0) return NO_DETAILS
      return (
        fetchListDetails(connection, sessionCache, lists)
          .then((load) => load.lists.map(toLoadedDetail))
          // Anything the shared loader or the indexing throws; the loader itself
          // skips a list that fails.
          .catch((error: unknown) => {
            console.error(error)
            return NO_DETAILS
          })
      )
    },
    { loadingValue: NO_DETAILS },
  )

  const listEntries = createMemo<ListEntry[]>(() => {
    const source = activeStore()
    // `getDeckCountLabel` and `t('domain.count.cards')` below both render text,
    // so this memo tracks the locale and re-derives every row on a switch.
    locale()
    const out: ListEntry[] = []
    for (const d of site.decks()) {
      const countLabel = getDeckCountLabel(d.format, d.cardCount)
      const href = listHref('deck', d.slug)
      out.push({
        kind: 'list',
        key: `list:${href}`,
        listKind: 'deck',
        href,
        image: d.featuredCardImage || '',
        name: d.name,
        subtitle: d.commander ? t('site.index.commander', { name: d.commander }) : undefined,
        label: countLabel.primary,
        labelSuffix: countLabel.suffix,
        total: getSummaryTotalPrice(d, source),
        missing: getSummaryMissingPriceCount(d, source),
        estimated: getSummaryEstimatedPriceCount(d, source) > 0,
      })
    }
    for (const c of site.collections()) {
      const href = listHref('collection', c.slug)
      out.push({
        kind: 'list',
        key: `list:${href}`,
        listKind: 'collection',
        href,
        image: c.featuredCardImage || '',
        name: c.name,
        label: t('domain.count.cards', { count: c.cardCount }),
        total: getSummaryTotalPrice(c, source),
        missing: getSummaryMissingPriceCount(c, source),
        estimated: false,
      })
    }
    for (const w of site.wantedLists()) {
      const href = listHref('wanted', w.slug)
      out.push({
        kind: 'list',
        key: `list:${href}`,
        listKind: 'wanted',
        href,
        image: w.featuredCardImage || '',
        name: w.name,
        label: t('domain.count.cards', { count: w.cardCount }),
        total: getSummaryTotalPrice(w, source),
        missing: getSummaryMissingPriceCount(w, source),
        estimated: getSummaryEstimatedPriceCount(w, source) > 0,
      })
    }
    return out
  })

  const findCommanderMatches = (q: string): CommanderEntry[] => {
    const scored: Scored<CommanderEntry>[] = []
    for (const d of site.decks()) {
      if (!d.commander) continue
      const score = scoreMatch(d.commander, q)
      if (score < 0) continue
      const href = listHref('deck', d.slug)
      scored.push({
        entry: {
          kind: 'commander',
          key: `commander:${href}`,
          href,
          image: d.featuredCardImage || '',
          commanderName: d.commander,
          deckName: d.name,
        },
        score,
      })
    }
    return topScored(scored, MAX_COMMANDER_RESULTS)
  }

  const findCardMatches = (q: string): CardEntry[] => {
    const scored: Scored<CardEntry>[] = []
    const useScryfall = site.useScryfallImgUrls()
    for (const detail of details()) {
      // A card belongs in the "Card" results once per list, regardless of how
      // many printings of it the list's card map holds. Distinct printings are
      // surfaced separately by findPrintingMatches; the row's count sums them.
      const seenNames = new Set<string>()
      for (const cand of detail.candidates) {
        if (!cand.cardName) continue
        const nameKey = cardNameKey(cand.cardName)
        if (seenNames.has(nameKey)) continue
        seenNames.add(nameKey)
        const score = scoreMatch(cand.cardName, q)
        if (score < 0) continue
        const image = resolveCardThumbnailUrl(cand.card, useScryfall) ?? ''
        const href = listHref(detail.kind, detail.slug)
        scored.push({
          entry: {
            kind: 'card',
            key: `card:${href}:${nameKey}`,
            href,
            image,
            cardName: cand.cardName,
            parentKind: detail.kind,
            parentName: detail.listName,
            // Always present: the map is built from these same candidates under
            // the same `cardNameKey`; `?? 0` just states that invariant honestly.
            quantity: detail.totalsByName.get(nameKey) ?? 0,
          },
          score,
        })
      }
    }
    return topScored(scored, MAX_CARD_RESULTS)
  }

  const findPrintingMatches = (q: string): PrintingEntry[] => {
    const scored: Scored<PrintingEntry>[] = []
    const useScryfall = site.useScryfallImgUrls()
    for (const detail of details()) {
      for (const cand of detail.candidates) {
        if (!cand.setCollectorKey || !cand.printing) continue
        const score = scoreMatch(cand.setCollectorKey, q)
        if (score < 0) continue
        const image = resolveCardThumbnailUrl(cand.card, useScryfall) ?? ''
        const href = listHref(detail.kind, detail.slug)
        scored.push({
          entry: {
            kind: 'printing',
            key: `printing:${href}:${cand.setCollectorKey}`,
            href,
            image,
            // Display re-cases only the set half; the folded key is for matching.
            setCollectorDisplay: printingLabel(cand.printing.set, cand.printing.collectorNumber),
            cardName: cand.cardName || undefined,
            parentKind: detail.kind,
            parentName: detail.listName,
            quantity: cand.quantity,
          },
          score,
        })
      }
    }
    return topScored(scored, MAX_PRINTING_RESULTS)
  }

  const findListMatches = (q: string): ListEntry[] => {
    const scored: Scored<ListEntry>[] = []
    for (const entry of listEntries()) {
      const score = scoreMatch(entry.name, q)
      if (score < 0) continue
      scored.push({ entry, score })
    }
    return topScored(scored, MAX_LIST_RESULTS)
  }

  const filtered = createMemo<QuickSwitchEntry[]>(() => {
    const q = query().trim()
    if (!q) return listEntries()
    return [
      ...findListMatches(q),
      ...findCommanderMatches(q),
      ...findCardMatches(q),
      ...findPrintingMatches(q),
    ]
  })

  // Opening the dialog highlights the top row, and a result list that shrinks
  // past the highlighted row moves it back there.
  const [activeIndex, setActiveIndex] = createSignal<number>((prev) => {
    if (!opened()) return 0
    const index = prev ?? 0
    return index >= filtered().length ? 0 : index
  })

  createEffect(opened, (isOpen) => {
    if (isOpen) inputEl?.focus()
  })

  createEffect(activeIndex, (idx) => {
    if (!listEl) return
    const child = listEl.children[idx]
    if (child instanceof HTMLElement) child.scrollIntoView({ block: 'nearest' })
  })

  const navigateToEntry = (entry: QuickSwitchEntry): void => {
    props.onClose()
    window.location.assign(entry.href)
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      props.onClose()
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const len = filtered().length
      if (len > 0) setActiveIndex((i) => (i + 1) % len)
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      const len = filtered().length
      if (len > 0) setActiveIndex((i) => (i - 1 + len) % len)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const entry = filtered()[activeIndex()]
      if (entry) navigateToEntry(entry)
    }
  }

  return (
    <Show when={opened()}>
      <div
        class="quick-switch-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={t('site.quickSwitch.title')}
        onClick={(e) => {
          if (e.target === e.currentTarget) props.onClose()
        }}
      >
        <div class="quick-switch-dialog" onKeyDown={onKeyDown}>
          <input
            ref={inputEl}
            class="quick-switch-input"
            type="text"
            placeholder={t('site.quickSwitch.placeholder')}
            value={query()}
            onInput={(e) => {
              setQuery(e.currentTarget.value)
              setActiveIndex(0)
            }}
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
          />
          <div
            class="quick-switch-results"
            ref={listEl}
            aria-busy={isPending(() => details()) ? 'true' : 'false'}
          >
            <Show
              when={filtered().length > 0}
              fallback={
                <Show
                  when={isPending(() => details())}
                  fallback={<div class="quick-switch-empty">{t('site.quickSwitch.noMatches')}</div>}
                >
                  <div class="quick-switch-empty" role="status">
                    {t('site.quickSwitch.loadingCards')}
                  </div>
                </Show>
              }
            >
              <For each={filtered()} keyed={(entry) => entry.key}>
                {(entry, i) => (
                  <QuickSwitchRow
                    entry={entry()}
                    active={activeIndex() === i()}
                    onHover={() => setActiveIndex(i())}
                    onPick={() => navigateToEntry(entry())}
                  />
                )}
              </For>
            </Show>
          </div>
          <div class="quick-switch-footer">
            <For each={QUICK_SWITCH_KEYS}>
              {(hint) => (
                <span>
                  <KeyChips keys={hint.keys} /> {t(hint.label)}
                </span>
              )}
            </For>
          </div>
        </div>
      </div>
    </Show>
  )
}

export function useQuickSwitchShortcut(toggle: () => void): void {
  onSettled(() => {
    const handler = (e: KeyboardEvent): void => {
      if (e.key !== 'k' && e.key !== 'K') return
      if (!e.ctrlKey) return
      e.preventDefault()
      toggle()
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  })
}
