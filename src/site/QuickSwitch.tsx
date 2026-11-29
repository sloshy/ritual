import type { Component, Accessor } from 'solid-js'
import { createSignal, createMemo, createEffect, onSettled, For, Show, useContext } from 'solid-js'
import type {
  DeckSummary,
  CollectionSummary,
  WantedListSummary,
  ListDetail,
} from '../list/site-data'
import type { PriceCurrency } from '../pricing/price-currency'
import { activeStore, pricesEnabled } from '../list-view/price-view'
import { TotalPrice } from './TotalPrice'
import { resolveCardThumbnailUrl } from '../card/image-sources'
import { scoreMatch } from './quick-switch-search'
import type { CardCandidate } from './quick-switch-candidates'
import { buildCandidates, cardNameKey, totalQuantityByName } from './quick-switch-candidates'
import { fetchJson } from '../list-view/fetch-json'
import { detailUrl, type DataConnection } from '../list-view/api-base'
import { SiteBackendContext } from './site-backend'
import {
  getSummaryEstimatedPriceCount,
  getSummaryMissingPriceCount,
  getSummaryTotalPrice,
} from '../pricing/price-summary'
import { getDeckCountLabel } from '../list/deck-format'
import { listHref, listRefKey } from '../list-view/combined-list'
import type { MessageKey } from '../i18n/messages/en'
import { useI18n } from '../ui/i18n'
import { KeyChips, type KeyHint } from '../ui/KeyHints'
import type { TranslateFn } from '../i18n/t'
import { printingLabel } from '../card/card-line-tail'

type ListKind = 'deck' | 'collection' | 'wanted'

/** The footer's keyboard affordances; key names stay English (owner decision). */
const QUICK_SWITCH_KEYS: readonly KeyHint[] = [
  { keys: ['↑', '↓'], label: 'site.quickSwitch.navigate' },
  { keys: ['Enter'], label: 'site.quickSwitch.open' },
  { keys: ['Esc'], label: 'site.quickSwitch.close' },
]

type ListEntry = {
  kind: 'list'
  listKind: ListKind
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
  href: string
  image: string
  commanderName: string
  deckName: string
}

type CardEntry = {
  kind: 'card'
  href: string
  image: string
  cardName: string
  parentKind: ListKind
  parentName: string
  /** Total copies of this card in the parent list, across all its printings. */
  quantity: number
}

type PrintingEntry = {
  kind: 'printing'
  href: string
  image: string
  setCollectorDisplay: string
  cardName?: string
  parentKind: ListKind
  parentName: string
  /** Copies of this exact printing in the parent list. */
  quantity: number
}

type QuickSwitchEntry = ListEntry | CommanderEntry | CardEntry | PrintingEntry

type Scored<T> = { entry: T; score: number }

type LoadedDetail = {
  kind: ListKind
  slug: string
  listName: string
  candidates: readonly CardCandidate[]
  /** Total copies per `cardNameKey` — fixed once the detail loads, so the keystroke path never rebuilds it. */
  totalsByName: ReadonlyMap<string, number>
}

function topScored<T>(items: Scored<T>[], limit: number): T[] {
  items.sort((a, b) => b.score - a.score)
  return items.slice(0, limit).map((s) => s.entry)
}

interface QuickSwitchProps {
  open: boolean
  onClose: () => void
  decks: Accessor<DeckSummary[] | null>
  collections: Accessor<CollectionSummary[] | null>
  wantedLists: Accessor<WantedListSummary[] | null>
  currency: Accessor<PriceCurrency>
  useScryfallImgUrls: Accessor<boolean>
}

/**
 * The kind badge on a result row, and the sentence naming the list a card was
 * found in — both as message *keys*, since these tables are built once at
 * import and would otherwise pin the dialog to the boot-time language.
 *
 * The subtitle used to be `in ${noun} "${name}"` off a table of bare nouns.
 * Splicing a noun into a preposition phrase does not survive translation (the
 * preposition, the article and the noun's case all move together), so each list
 * kind now carries its whole sentence.
 */
const KIND_LABEL = {
  deck: 'site.quickSwitch.kindDeck',
  collection: 'site.quickSwitch.kindCollection',
  wanted: 'site.quickSwitch.kindWanted',
  commander: 'site.quickSwitch.kindCommander',
  card: 'site.quickSwitch.kindCard',
  printing: 'site.quickSwitch.kindPrinting',
} as const satisfies Record<ListKind | 'commander' | 'card' | 'printing', MessageKey>

const KIND_PARENT_MESSAGE = {
  deck: 'site.quickSwitch.inDeck',
  collection: 'site.quickSwitch.inCollection',
  wanted: 'site.quickSwitch.inWanted',
} as const satisfies Record<ListKind, MessageKey>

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

export const QuickSwitch: Component<QuickSwitchProps> = (props) => {
  const { t, locale } = useI18n()
  const backend = useContext(SiteBackendContext)
  // Opening the dialog starts a fresh query.
  const [query, setQuery] = createSignal<string>((prev) => (props.open ? '' : (prev ?? '')))
  const [details, setDetails] = createSignal<LoadedDetail[]>([])
  let inputEl: HTMLInputElement | undefined
  let listEl: HTMLDivElement | undefined
  let detailFetchStarted = false

  const fetchDetailFor = async (
    connection: DataConnection,
    kind: ListKind,
    slug: string,
    listName: string,
  ): Promise<LoadedDetail | null> => {
    try {
      const data = await fetchJson<ListDetail>(detailUrl(connection.base, kind, slug))
      const candidates = buildCandidates(data)
      return { kind, slug, listName, candidates, totalsByName: totalQuantityByName(candidates) }
    } catch (e) {
      console.error(
        t('site.quickSwitch.loadFailedLog', { list: listRefKey({ type: kind, slug }) }),
        e,
      )
      return null
    }
  }

  const loadAllDetails = async (
    connection: DataConnection,
    decks: DeckSummary[],
    collections: CollectionSummary[],
    wantedLists: WantedListSummary[],
  ): Promise<void> => {
    const tasks: Promise<LoadedDetail | null>[] = []
    for (const d of decks) tasks.push(fetchDetailFor(connection, 'deck', d.slug, d.name))
    for (const c of collections) {
      tasks.push(fetchDetailFor(connection, 'collection', c.slug, c.name))
    }
    for (const w of wantedLists) tasks.push(fetchDetailFor(connection, 'wanted', w.slug, w.name))
    const results = await Promise.all(tasks)
    setDetails(results.filter((r): r is LoadedDetail => r !== null))
  }

  const listEntries = createMemo<ListEntry[]>(() => {
    const source = activeStore()
    // `getDeckCountLabel` and `t('domain.count.cards')` below both render text,
    // so this memo tracks the locale and re-derives every row on a switch.
    locale()
    const out: ListEntry[] = []
    for (const d of props.decks() ?? []) {
      const countLabel = getDeckCountLabel(d.format, d.cardCount)
      out.push({
        kind: 'list',
        listKind: 'deck',
        href: listHref('deck', d.slug),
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
    for (const c of props.collections() ?? []) {
      out.push({
        kind: 'list',
        listKind: 'collection',
        href: listHref('collection', c.slug),
        image: c.featuredCardImage || '',
        name: c.name,
        label: t('domain.count.cards', { count: c.cardCount }),
        total: getSummaryTotalPrice(c, source),
        missing: getSummaryMissingPriceCount(c, source),
        estimated: false,
      })
    }
    for (const w of props.wantedLists() ?? []) {
      out.push({
        kind: 'list',
        listKind: 'wanted',
        href: listHref('wanted', w.slug),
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
    for (const d of props.decks() ?? []) {
      if (!d.commander) continue
      const score = scoreMatch(d.commander, q)
      if (score < 0) continue
      scored.push({
        entry: {
          kind: 'commander',
          href: listHref('deck', d.slug),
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
    const useScryfall = props.useScryfallImgUrls()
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
        scored.push({
          entry: {
            kind: 'card',
            href: listHref(detail.kind, detail.slug),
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
    const useScryfall = props.useScryfallImgUrls()
    for (const detail of details()) {
      for (const cand of detail.candidates) {
        if (!cand.setCollectorKey || !cand.printing) continue
        const score = scoreMatch(cand.setCollectorKey, q)
        if (score < 0) continue
        const image = resolveCardThumbnailUrl(cand.card, useScryfall) ?? ''
        scored.push({
          entry: {
            kind: 'printing',
            href: listHref(detail.kind, detail.slug),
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
    if (!props.open) return 0
    const index = prev ?? 0
    return index >= filtered().length ? 0 : index
  })

  createEffect(
    () => props.open,
    (isOpen) => {
      if (!isOpen) return
      inputEl?.focus()
      if (!detailFetchStarted) {
        const decks = props.decks()
        const collections = props.collections()
        const wantedLists = props.wantedLists()
        if (decks !== null && collections !== null && wantedLists !== null) {
          detailFetchStarted = true
          void loadAllDetails(backend.connection(), decks, collections, wantedLists)
        }
      }
    },
  )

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
    <Show when={props.open}>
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
          <div class="quick-switch-results" ref={listEl}>
            <Show
              when={filtered().length > 0}
              fallback={<div class="quick-switch-empty">{t('site.quickSwitch.noMatches')}</div>}
            >
              <For each={filtered()}>
                {(entry, i) => {
                  return (
                    <button
                      type="button"
                      class={[
                        'quick-switch-row',
                        { 'quick-switch-row-active': activeIndex() === i() },
                      ]}
                      onMouseEnter={() => setActiveIndex(i())}
                      onClick={() => navigateToEntry(entry)}
                    >
                      <div class="quick-switch-thumb">
                        <Show
                          when={entry.image}
                          fallback={<div class="quick-switch-thumb-empty" />}
                        >
                          <img src={entry.image} alt="" loading="lazy" />
                        </Show>
                      </div>
                      <div class="quick-switch-row-main">
                        <div class="quick-switch-row-title">
                          <span class="quick-switch-row-kind">{entryKindLabel(entry, t)}</span>
                          <span class="quick-switch-row-name">{entryPrimary(entry)}</span>
                          {entry.kind === 'printing' && entry.cardName ? (
                            <span class="quick-switch-row-name-aux">{entry.cardName}</span>
                          ) : null}
                        </div>
                        {/* Called inside JSX (not hoisted to a const) so the locale
                            read inside stays inside a render effect and the row
                            relabels on a language switch. */}
                        <Show when={entrySubtitle(entry, t)}>
                          {(subtitle) => <div class="quick-switch-row-subtitle">{subtitle()}</div>}
                        </Show>
                      </div>
                      {entry.kind === 'list' ? (
                        <div class="quick-switch-row-meta">
                          <span class="quick-switch-row-count">
                            <span>{entry.label}</span>
                            <Show when={entry.labelSuffix}>
                              <span class="quick-switch-row-count-suffix">{entry.labelSuffix}</span>
                            </Show>
                          </span>
                          <Show when={pricesEnabled()}>
                            <span class="quick-switch-row-price">
                              <TotalPrice
                                amount={entry.total}
                                currency={props.currency()}
                                missing={entry.missing}
                                estimated={entry.estimated}
                              />
                            </span>
                          </Show>
                        </div>
                      ) : null}
                      {entry.kind === 'card' || entry.kind === 'printing' ? (
                        <div class="quick-switch-row-meta">
                          <span class="quick-switch-row-qty">
                            {t('site.quickSwitch.quantity', { count: entry.quantity })}
                          </span>
                        </div>
                      ) : null}
                    </button>
                  )
                }}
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
