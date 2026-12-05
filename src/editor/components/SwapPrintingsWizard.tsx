import type { JSX } from '@solidjs/web'
import { createDeferred, createMemo, createSignal, Show, Switch, Match } from 'solid-js'
import type { ScryfallCard } from '../../scryfall/types'
import type { PriceCurrency } from '../../pricing/price-currency'
import { displayLanguage, scryfallCardLanguage } from '../../card/card-language'
import { displayFinish } from '../../card/finish-condition'
import { getCardImageUrl } from '../../card/card-image'
import { enabledScopeRefs } from '../../list-view/find-scope'
import type { ListRefKey, NamedListRef } from '../../list-view/combined-list'
import { sitePriceForFinish } from '../../list-view/price-view'
import { usePricing } from '../../list-view/pricing'
import { usePrintingQuotes } from '../../list-view/printing-quotes'
import { isCardSideways } from '../../card/image-sources'
import { TooltipOverlay } from '../../ui/TooltipOverlay'
import { useTooltip } from '../../ui/useTooltip'
import { sameItems } from '../../ui/equals'
import { createOpeningSeed } from '../../ui/opening-seed'
import { Modal } from '../../ui/Modal'
import { useT } from '../../ui/i18n'
import {
  attachReplacements,
  candidatePrice,
  collectSwapCandidates,
  displacedDestinationRequired,
  pinningMoves,
  planAllMoves,
  summarize,
  targetPinsPrinting,
} from '../swap-printings'
import type {
  CardSwapPlan,
  ChosenPrinting,
  DisplacedPolicy,
  FinishFilter,
  PlannedMoves,
  PriceOf,
  SwapCandidate,
  SwapMode,
  SwapMove,
  SwapSourceList,
  SwapSourceLoad,
  SwapSourceProvider,
  SwapSummary,
  SwapTarget,
  UnpricedPolicy,
} from '../swap-printings'
import {
  afterPlanning,
  autoPlanAll,
  consumedByOthers,
  defaultSourceExclusion,
  emptyPlan,
  needsManualKeys,
  previousStep,
  scopeKey,
  setAllocation,
  swapTargetKey,
  visibleSteps,
  type StepContext,
  type SwapWizardStep,
} from '../swap-printings/wizard-state'
import { CardsStep } from './swap-printings/CardsStep'
import { SourcesStep } from './swap-printings/SourcesStep'
import { ModeStep } from './swap-printings/ModeStep'
import { PickStep } from './swap-printings/PickStep'
import { ReplacementsStep } from './swap-printings/ReplacementsStep'
import { ReviewStep } from './swap-printings/ReviewStep'
import { SummaryStep } from './swap-printings/SummaryStep'
import { CardPreviewContext, StepIndicator, type CardPreviewControl } from './swap-printings/shared'

export { swapTargetKey }

/** What the wizard is opened with. */
export type SwapWizardRequest = {
  /** The lines of the edited list, pinned and name-only alike, in list order. */
  targets: SwapTarget[]
  /** Keys ({@link swapTargetKey}) pre-checked on the Cards step; undefined = all. */
  preselected?: ReadonlySet<string>
  /** Single-card entry: skip straight to that card's picker (sources/mode at their defaults). */
  singleCard?: boolean
}

export type SwapPrintingsWizardProps = {
  /** The open request; null = closed. */
  request: SwapWizardRequest | null
  onClose: () => void
  /** Apply the planned moves into the editor; the wizard closes itself afterwards. */
  onApply: (moves: SwapMove[]) => void
  /** Other lists + their loader + full printings (for printing-less entries). */
  provider: SwapSourceProvider
  /** The list being edited (never a source). */
  editedRef: NamedListRef
  /** Real lists (deck/collection, never wanted, never the edited list) offered as displaced-copy destinations. */
  displacedTargets: () => NamedListRef[]
  currency: PriceCurrency
}

/** No replacement picks: what Apply reads while the option is off. */
const NO_PICKS: ReadonlyMap<string, ChosenPrinting> = new Map()

/**
 * What one run of the wizard starts from, copied out of its request and the
 * provider when the run opens, so a later change to the provider's lists does
 * not reset a choice made in the run.
 */
type SwapRunSeed = {
  /** The request this run was opened with. */
  readonly request: SwapWizardRequest
  /** The keys ({@link swapTargetKey}) pre-checked on the Cards step. */
  readonly checked: readonly string[]
  /** The source lists off by default (the wanted lists). */
  readonly excluded: ReadonlySet<ListRefKey>
  /** The scope a single-card run loads at once; null when the Sources step picks it. */
  readonly scope: readonly NamedListRef[] | null
}

/** No scope asked for: the run has not reached the Sources step, or no run is open. */
type SwapSourcesIdle = { readonly status: 'idle' }

/** The sources as loaded for one scope. */
type SwapSourcesReady = {
  readonly status: 'ready'
  /** The scope object this value was loaded for. */
  readonly scope: readonly NamedListRef[]
  /** The lists that loaded. */
  readonly lists: readonly SwapSourceList[]
  /** Source lists the load could not read; their copies are not on offer. */
  readonly failed: readonly NamedListRef[]
}

/** The load for one scope failed; asking again (Back, then Next) retries it. */
type SwapSourcesFailed = {
  readonly status: 'failed'
  /** The scope object this value was loaded for. */
  readonly scope: readonly NamedListRef[]
}

/** The sources as answered for one scope. */
type SwapSourcesLoaded = SwapSourcesReady | SwapSourcesFailed

/**
 * The wizard's sources. Each loaded value names the scope object it was loaded
 * for, so a value loaded for another scope (the previous run's, or one a retry
 * replaced) is never read as the current one.
 */
type SwapSourcesState = SwapSourcesIdle | SwapSourcesLoaded

const SOURCES_IDLE: SwapSourcesIdle = { status: 'idle' }

/** No source list could be read, or none is loaded. */
const NO_FAILED_SOURCES: readonly NamedListRef[] = []

/** The step-indicator caption of each step. */
const STEP_LABELS = {
  cards: 'ui.swap.step.cards',
  sources: 'ui.swap.step.sources',
  mode: 'ui.swap.step.mode',
  pick: 'ui.swap.step.pick',
  review: 'ui.swap.step.review',
  replacements: 'ui.swap.step.replacements',
  summary: 'ui.swap.step.summary',
} as const satisfies Record<SwapWizardStep, string>

/**
 * The batch "Swap Printings" wizard: Cards → Sources → Mode → Pick/Review →
 * Summary, ending in `onApply(moves)`. State lives in signals here; the pure
 * transitions are in `swap-printings/wizard-state.ts` and the planner in
 * `swap-printings/`.
 */
export function SwapPrintingsWizard(props: SwapPrintingsWizardProps): JSX.Element {
  const t = useT()
  const pricing = usePricing()

  // ── The run ───────────────────────────────────────────────────────────
  // The open request and the provider, gated on identity: the props arrive
  // through getters on the swap controller's constant object, and these two
  // memos gate the reads, so a re-read of the same object (a currency change
  // re-runs the readers) is neither a new run nor a reason to ask the provider
  // anything again.
  const request = createMemo(() => props.request)
  const provider = createMemo(() => props.provider)
  // The provider never lists the edited list (the swap controller owns that rule).
  const sourceLists = createMemo<NamedListRef[]>(() => provider().lists())

  const readSeed = (opened: SwapWizardRequest): SwapRunSeed => {
    const keys = opened.targets.map(swapTargetKey)
    const preselected = opened.preselected
    const checked = preselected ? keys.filter((key) => preselected.has(key)) : keys
    const lists = sourceLists()
    const excluded = defaultSourceExclusion(lists)
    return {
      request: opened,
      checked,
      excluded,
      scope: opened.singleCard ? enabledScopeRefs(excluded, lists) : null,
    }
  }
  // What this run started from (null while closed): kept while the request is
  // the same object, read again for a new one.
  const { seed, perOpening: perRun } = createOpeningSeed(request, readSeed)
  const ready = (): boolean => seed() !== null

  // ── Run state (afresh on every run) ───────────────────────────────────
  const [step, setStep] = createSignal(
    perRun<SwapWizardStep>((start) => (start.request.singleCard ? 'pick' : 'cards'), 'cards'),
  )
  const [checked, setChecked] = createSignal(
    perRun<Set<string>>((start) => new Set(start.checked), new Set()),
  )
  const [excluded, setExcluded] = createSignal(
    perRun<Set<ListRefKey>>((start) => new Set(start.excluded), new Set()),
  )
  /**
   * The source scope asked for; null until the run asks for one, and while
   * closed. Not kept for the exit animation as the rest is: it is the sources'
   * key, so a kept scope would keep the request alive after the run closed. A
   * new object is a new load.
   */
  const [scope, setScope] = createSignal<readonly NamedListRef[] | null>(
    () => seed()?.scope ?? null,
  )
  const [mode, setMode] = createSignal(perRun<SwapMode>(() => 'manual', 'manual'))
  const [unpriced, setUnpriced] = createSignal(perRun<UnpricedPolicy>(() => 'skip', 'skip'))
  const [finish, setFinish] = createSignal(perRun<FinishFilter>(() => 'any', 'any'))
  const [displaced, setDisplaced] = createSignal(
    perRun<DisplacedPolicy>(() => ({ kind: 'swap' }), { kind: 'swap' }),
  )
  /** Plans by target key; a missing entry means "untouched" (every copy keeps its printing). */
  const [plans, setPlans] = createSignal(
    perRun<Map<string, CardSwapPlan>>(() => new Map(), new Map()),
  )
  // The pick queue is always a subset of the checked cards; a single-card run
  // starts on it.
  const [pickQueue, setPickQueue] = createSignal(
    perRun<string[]>((start) => (start.request.singleCard ? [...start.checked] : []), []),
  )
  const [pickIndex, setPickIndex] = createSignal(perRun(() => 0, 0))
  const [pickFromReview, setPickFromReview] = createSignal(perRun(() => false, false))
  const [pickFinish, setPickFinish] = createSignal(perRun<FinishFilter>(() => 'any', 'any'))
  const [query, setQuery] = createSignal(perRun(() => '', ''))
  const [fallback, setFallback] = createSignal(
    perRun<NamedListRef | undefined>(() => undefined, undefined),
  )
  /** The "replace taken copies" option: offer a replacement pick per source list and printing taken for a name-only card. */
  const [replaceTaken, setReplaceTaken] = createSignal(perRun(() => false, false))
  /** The replacement chosen per `replacementKey`. */
  const [picks, setPicks] = createSignal(
    perRun<Map<string, ChosenPrinting>>(() => new Map(), new Map()),
  )

  // ── Sources ───────────────────────────────────────────────────────────
  // Deferred, so asking for a scope holds nothing: the steps read the state
  // below, which says "loading" until the value for the scope asked for lands.
  // The loader cannot reject: a failure is a value, retried by asking again.
  // Its placeholder is idle, which `currentSources` reads as nothing loaded,
  // so the first value does not depend on the wizard being built closed.
  // While a run is open, what the provider reads before its first `await` is
  // tracked here too: on the public site that is the backend connection, so a
  // backend that degrades mid-run asks for the same scope object again, and
  // the answer replaces the lists under any plans already made.
  const sourcesState = createDeferred<SwapSourcesState>(
    () => {
      const refs = scope()
      if (refs === null) return SOURCES_IDLE
      return provider()
        .load(refs)
        .then(
          (result: SwapSourceLoad): SwapSourcesState => ({
            status: 'ready',
            scope: refs,
            lists: result.lists,
            failed: result.failed,
          }),
          (error: unknown): SwapSourcesState => {
            console.error(error)
            return { status: 'failed', scope: refs }
          },
        )
    },
    { loadingValue: SOURCES_IDLE },
  )
  /** The sources loaded for the scope now asked for; null while that scope loads, or before any is asked. */
  const currentSources = (): SwapSourcesLoaded | null => {
    const state = sourcesState()
    return state.status !== 'idle' && state.scope === scope() ? state : null
  }
  const loading = (): boolean => scope() !== null && currentSources() === null
  const sources = (): readonly SwapSourceList[] | null => {
    const state = currentSources()
    return state?.status === 'ready' ? state.lists : null
  }
  /** Source lists the load could not read; their copies are not on offer. */
  const failedSources = (): readonly NamedListRef[] => {
    const state = currentSources()
    return state?.status === 'ready' ? state.failed : NO_FAILED_SOURCES
  }
  const loadFailed = (): boolean => currentSources()?.status === 'failed'

  // ── Derived ───────────────────────────────────────────────────────────
  const singleCard = (): boolean => request()?.singleCard === true
  const targets = (): SwapTarget[] => request()?.targets ?? []
  const targetByKey = createMemo<Map<string, SwapTarget>>(
    () => new Map(targets().map((target) => [swapTargetKey(target), target])),
  )
  const checkedKeys = createMemo<string[]>(() =>
    targets()
      .map(swapTargetKey)
      .filter((key) => checked().has(key)),
  )
  const enabledRefs = createMemo<NamedListRef[]>(() => enabledScopeRefs(excluded(), sourceLists()))
  const displacedTargets = createMemo<NamedListRef[]>(() => props.displacedTargets())

  /**
   * The live price of one copy under the site's price source; 0 (no price)
   * reads as null. A non-English copy whose resolved object is the English
   * printing stays unpriced rather than borrowing English money — the same
   * refusal `price-view.ts` applies to non-English card objects.
   */
  const priceOf: PriceOf = (card, finishOf, language) => {
    if (!card) return null
    if (displayLanguage(language) !== 'en' && scryfallCardLanguage(card) === 'en') return null
    return (
      sitePriceForFinish(pricing.reads, card, displayFinish(card, finishOf), props.currency) || null
    )
  }
  /** Structural collection — prices are read live by the rows and stamped on at plan time. */
  const noPrice: PriceOf = () => null

  /**
   * Candidates per checked target. Deliberately collected without prices so
   * the memo depends on the sources and the selection only — pricing inside
   * it would subscribe this whole walk to every arriving quote.
   */
  const candidatesByKey = createMemo<Map<string, SwapCandidate[]>>(() => {
    const loaded = sources()
    const result = new Map<string, SwapCandidate[]>()
    if (!loaded) return result
    for (const key of checkedKeys()) {
      const target = targetByKey().get(key)
      if (target) result.set(key, collectSwapCandidates(target, loaded, noPrice))
    }
    return result
  })
  const candidatesFor = (key: string): SwapCandidate[] => candidatesByKey().get(key) ?? []
  /** The candidates with the price the auto ranking reads, as of now. */
  const pricedCandidatesFor = (key: string): SwapCandidate[] =>
    candidatesFor(key).map((candidate) =>
      candidate.kind === 'printing'
        ? { ...candidate, price: candidatePrice(candidate, priceOf) }
        : candidate,
    )
  /** {@link pricedCandidatesFor} by target, as the auto planner asks for them. */
  function pricedCandidatesOfTarget(target: SwapTarget): SwapCandidate[] {
    return pricedCandidatesFor(swapTargetKey(target))
  }

  // Every card a price may be asked for — targets, candidates, and the
  // printings chosen for printing-less picks — so Card Kingdom quotes resolve.
  const quoteCards = createMemo<ScryfallCard[]>(() => {
    const cards: ScryfallCard[] = []
    for (const target of targets()) if (target.card) cards.push(target.card)
    for (const candidates of candidatesByKey().values()) {
      for (const candidate of candidates) if (candidate.card) cards.push(candidate.card)
    }
    for (const plan of plans().values()) {
      for (const allocation of plan.allocations) {
        if (allocation.printing) cards.push(allocation.printing.card)
      }
    }
    for (const pick of picks().values()) cards.push(pick.card)
    return cards
  })
  const printingQuotes = usePrintingQuotes(quoteCards)

  /**
   * Whether prices are still arriving: under the Card Kingdom source the
   * quotes for the candidate cards are fetched on demand, and an auto plan
   * snapshotted before they land would flag every card unpriced. The Mode
   * step's Next (the only place auto plans are built) waits for them. This
   * wizard's own request: other surfaces' quotes do not hold it.
   */
  const quotesSettling = (): boolean => printingQuotes.loading()

  const planFor = (key: string): CardSwapPlan | undefined => {
    const existing = plans().get(key)
    if (existing) return existing
    const target = targetByKey().get(key)
    return target ? emptyPlan(target, candidatesFor(key)) : undefined
  }
  const activePlans = createMemo<CardSwapPlan[]>(() => {
    const result: CardSwapPlan[] = []
    for (const key of checkedKeys()) {
      const plan = planFor(key)
      if (plan) result.push(plan)
    }
    return result
  })

  const currentPickKey = (): string | undefined => pickQueue()[pickIndex()]
  const consumedElsewhere = createMemo<ReadonlyMap<string, number>>(() =>
    consumedByOthers(plans(), currentPickKey() ?? '', checked()),
  )

  const needsFallback = createMemo<boolean>(() =>
    displacedDestinationRequired(activePlans(), displaced()),
  )
  const planned = createMemo<PlannedMoves>(() =>
    planAllMoves(activePlans(), props.editedRef, displaced(), fallback()),
  )
  /** The planned moves with the chosen replacements attached — what Apply hands over. */
  const hasNameOnly = createMemo<boolean>(() =>
    checkedKeys().some((key) => {
      const target = targetByKey().get(key)
      return target !== undefined && !targetPinsPrinting(target)
    }),
  )
  const pinning = createMemo<SwapMove[]>(() => pinningMoves(planned().moves), { equals: sameItems })
  const hasReplacements = (): boolean => replaceTaken() && pinning().length > 0
  // Picks made and then switched off (the option unticked on the way back)
  // must not ride out on Apply.
  const finalMoves = createMemo<SwapMove[]>(
    () => attachReplacements(planned().moves, hasReplacements() ? picks() : NO_PICKS),
    { equals: sameItems },
  )
  const summary = createMemo<SwapSummary>(() => summarize(activePlans(), finalMoves(), priceOf))
  const canApply = (): boolean =>
    planned().moves.length > 0 &&
    !(needsFallback() && !fallback()) &&
    !planned().flags.includes('needs-displaced-destination')

  // ── Loading ───────────────────────────────────────────────────────────
  /**
   * Ask for the candidates of `refs` (the enabled sources by default) unless
   * that scope is already asked for and has not failed: a failed load is asked
   * again, as a new scope object. A caller that has just written the exclusion
   * passes the refs it computed: a read lags the write until the flush, so
   * `enabledRefs()` would still name the old scope.
   */
  const ensureLoaded = (refs: readonly NamedListRef[] = enabledRefs()): void => {
    const asked = scope()
    if (asked !== null && scopeKey(asked) === scopeKey(refs) && !loadFailed()) return
    setScope([...refs])
    // Plans were built against the previous scope's candidates.
    setPlans(new Map())
  }

  const close = (): void => props.onClose()

  // ── Transitions ───────────────────────────────────────────────────────
  const startPlanning = (): void => {
    const keys = checkedKeys()
    setPickFromReview(false)
    setPickIndex(0)
    setPickFinish(finish())
    setQuery('')
    const current = mode()
    if (current === 'manual') {
      setPickQueue(keys)
      // The context as just written: reads lag the writes above until the flush.
      setStep(
        keys.length > 0
          ? 'pick'
          : afterPlanning({ ...stepContext(), pickFromReview: false, hasPickQueue: false }),
      )
      return
    }
    const targetsToPlan = keys.flatMap((key) => {
      const target = targetByKey().get(key)
      return target ? [target] : []
    })
    const result = autoPlanAll(
      targetsToPlan,
      pricedCandidatesOfTarget,
      swapTargetKey,
      { mode: current, unpriced: unpriced(), finish: finish() },
      priceOf,
    )
    setPlans(result)
    const manual = needsManualKeys(result)
    setPickQueue(manual)
    setStep(manual.length > 0 ? 'pick' : 'review')
  }

  const advancePick = (): void => {
    if (pickIndex() < pickQueue().length - 1) {
      setPickIndex((i) => i + 1)
      setQuery('')
      return
    }
    setStep(pickFromReview() || mode() !== 'manual' ? 'review' : afterPlanning(stepContext()))
  }

  const goNext = (): void => {
    switch (step()) {
      case 'cards':
        setStep('sources')
        return
      case 'sources':
        ensureLoaded()
        setStep('mode')
        return
      case 'mode':
        startPlanning()
        return
      case 'pick':
        advancePick()
        return
      case 'review':
        setStep(afterPlanning(stepContext()))
        return
      case 'replacements':
        setStep('summary')
        return
      case 'summary':
        return
    }
  }

  const stepContext = (): StepContext => ({
    mode: mode(),
    singleCard: singleCard(),
    pickFromReview: pickFromReview(),
    hasPickQueue: pickQueue().length > 0,
    hasReplacements: hasReplacements(),
  })

  const goBack = (): void => {
    const previous = previousStep(step(), stepContext())
    if (!previous) return
    if (previous === 'pick') setPickIndex(Math.max(0, pickQueue().length - 1))
    setStep(previous)
  }

  const changeFromReview = (key: string): void => {
    setPickQueue([key])
    setPickIndex(0)
    setPickFromReview(true)
    setQuery('')
    setStep('pick')
  }

  const setPickCount = (
    candidate: SwapCandidate,
    count: number,
    printing?: ChosenPrinting,
  ): void => {
    const key = currentPickKey()
    const plan = key === undefined ? undefined : planFor(key)
    if (key === undefined || !plan) return
    setPlans((prev) => {
      const next = new Map(prev)
      next.set(key, setAllocation(plan, candidate, count, printing))
      return next
    })
  }

  const setPick = (key: string, printing: ChosenPrinting | undefined): void => {
    setPicks((prev) => {
      const next = new Map(prev)
      if (printing) next.set(key, printing)
      else next.delete(key)
      return next
    })
  }

  const apply = (): void => {
    if (!canApply()) return
    props.onApply(finalMoves())
    close()
  }

  const nextDisabled = (): boolean => {
    switch (step()) {
      case 'cards':
        return checked().size === 0
      case 'sources':
        return enabledRefs().length === 0
      case 'mode':
        return loading() || loadFailed() || sources() === null || quotesSettling()
      case 'pick':
        return sources() === null
      // Rows left without a pick are a deliberate "no replacement".
      case 'replacements':
        return false
      default:
        return false
    }
  }

  const steps = createMemo<SwapWizardStep[]>(() => visibleSteps(stepContext()), {
    equals: sameItems,
  })
  const canGoBack = (): boolean => previousStep(step(), stepContext()) !== null

  // The hover preview every step shares. It lives in the Modal's overlay slot
  // so it escapes the panel's scroll clipping, and a card that resolved to
  // nothing still previews — as the placeholder, not as no preview at all.
  // Art comes straight from the card object (never the baked `images/<id>.jpg`
  // path) because the picker's grid shows arbitrary Scryfall printings the site
  // never baked — the same rule the add-card printing grid follows.
  // A row hovered when the step (or the whole run) changes under the cursor
  // never gets its mouseleave, so the preview is cleared on every transition.
  const tip = useTooltip({ resetOn: [step, request] })
  const preview: CardPreviewControl = {
    show: (card) => {
      tip.setTooltip({
        src: card ? getCardImageUrl(card) : null,
        sideways: isCardSideways(card),
      })
    },
    hide: () => tip.setTooltip(null),
  }

  return (
    <Modal
      open={request() !== null}
      onClose={close}
      size="lg"
      panelClass="swap-wizard-modal"
      aria-label={t('ui.swap.aria')}
      overlay={
        <TooltipOverlay
          tooltip={tip.tooltip()}
          pos={tip.tooltipPos()}
          tooltipRef={tip.tooltipRef}
          class="swap-wizard-tooltip"
        />
      }
    >
      <CardPreviewContext value={preview}>
        <Show when={ready()}>
          <div class="search-modal-header swap-wizard-header">
            <Show when={canGoBack()}>
              <button type="button" class="search-tab-btn" onClick={goBack}>
                {t('ui.swap.back')}
              </button>
            </Show>
            <h3 class="modal-heading-flex">{t('ui.swap.title')}</h3>
            <StepIndicator steps={steps()} current={step()} label={(s) => t(STEP_LABELS[s])} />
          </div>
          <div class="search-modal-body swap-wizard-body">
            <Switch>
              <Match when={step() === 'cards'}>
                <CardsStep
                  targets={targets()}
                  targetKey={swapTargetKey}
                  checked={checked}
                  onToggle={(key) =>
                    setChecked((prev) => {
                      const next = new Set(prev)
                      if (next.has(key)) next.delete(key)
                      else next.add(key)
                      return next
                    })
                  }
                  onSetAll={(on) =>
                    setChecked(on ? new Set(targets().map(swapTargetKey)) : new Set<string>())
                  }
                />
              </Match>
              <Match when={step() === 'sources'}>
                <SourcesStep
                  lists={sourceLists}
                  excluded={excluded}
                  setExcluded={setExcluded}
                  enabledCount={() => enabledRefs().length}
                />
              </Match>
              <Match when={step() === 'mode'}>
                <ModeStep
                  mode={mode}
                  setMode={setMode}
                  unpriced={unpriced}
                  setUnpriced={setUnpriced}
                  finish={finish}
                  setFinish={setFinish}
                  displaced={displaced}
                  setDisplaced={setDisplaced}
                  displacedTargets={displacedTargets}
                  hasNameOnly={hasNameOnly}
                  replaceTaken={replaceTaken}
                  setReplaceTaken={setReplaceTaken}
                />
                <LoadStatus
                  loading={loading() || quotesSettling()}
                  failed={loadFailed()}
                  unreadable={failedSources().length}
                />
              </Match>
              <Match when={step() === 'pick'}>
                <Show
                  when={sources() !== null}
                  fallback={
                    <LoadStatus
                      loading={loading()}
                      failed={loadFailed()}
                      unreadable={failedSources().length}
                    />
                  }
                >
                  <Show when={currentPickKey()} keyed>
                    {(key) => (
                      <Show when={planFor(key)}>
                        {(plan) => (
                          <PickStep
                            plan={plan}
                            consumed={consumedElsewhere}
                            index={pickIndex() + 1}
                            total={pickQueue().length}
                            onPrev={pickIndex() > 0 ? () => setPickIndex((i) => i - 1) : null}
                            onNext={
                              pickIndex() < pickQueue().length - 1
                                ? () => setPickIndex((i) => i + 1)
                                : null
                            }
                            onSetCount={setPickCount}
                            finish={pickFinish}
                            setFinish={setPickFinish}
                            query={query}
                            setQuery={setQuery}
                            active={() => request() !== null && step() === 'pick'}
                            printings={provider().printings}
                            priceOf={priceOf}
                            currency={props.currency}
                          />
                        )}
                      </Show>
                    )}
                  </Show>
                </Show>
              </Match>
              <Match when={step() === 'review'}>
                <ReviewStep
                  keys={checkedKeys}
                  planFor={planFor}
                  priceOf={priceOf}
                  currency={props.currency}
                  onChange={changeFromReview}
                />
              </Match>
              <Match when={step() === 'replacements'}>
                <ReplacementsStep
                  moves={pinning}
                  picks={picks}
                  onPick={setPick}
                  query={query}
                  setQuery={setQuery}
                  active={() => request() !== null && step() === 'replacements'}
                  printings={provider().printings}
                  priceOf={priceOf}
                  currency={props.currency}
                />
              </Match>
              <Match when={step() === 'summary'}>
                <SummaryStep
                  moves={finalMoves}
                  summary={summary}
                  needsFallback={needsFallback}
                  fallback={fallback}
                  setFallback={setFallback}
                  displacedTargets={displacedTargets}
                  currency={props.currency}
                />
              </Match>
            </Switch>
          </div>
          <div class="confirm-dialog-actions swap-wizard-footer">
            <Show
              when={step() === 'summary'}
              fallback={
                <>
                  <button type="button" class="btn btn-secondary" onClick={close}>
                    {t('ui.dialog.cancel')}
                  </button>
                  <button
                    type="button"
                    class="btn btn-primary"
                    disabled={nextDisabled()}
                    onClick={goNext}
                  >
                    {t('ui.swap.next')}
                  </button>
                </>
              }
            >
              <button type="button" class="btn btn-secondary" onClick={close}>
                {t('ui.swap.discard')}
              </button>
              <button type="button" class="btn btn-primary" disabled={!canApply()} onClick={apply}>
                {t('ui.swap.apply')}
              </button>
            </Show>
          </div>
        </Show>
      </CardPreviewContext>
    </Modal>
  )
}

type LoadStatusProps = {
  loading: boolean
  failed: boolean
  /** Source lists the load could not read (the rest loaded); 0 when every list came through. */
  unreadable: number
}

/**
 * The source-loading status line shown under the Mode step and in place of an
 * unloaded picker, plus — once loaded — a note for any list that could not be
 * read, so a missing candidate is explained rather than silently absent.
 */
function LoadStatus(props: LoadStatusProps): JSX.Element {
  const t = useT()
  return (
    <>
      <Show when={props.loading || props.failed}>
        <p
          class={['swap-wizard-note', { 'swap-wizard-note--warning': props.failed }]}
          role="status"
        >
          {props.failed ? t('ui.swap.sources.loadFailed') : t('ui.swap.sources.loading')}
        </p>
      </Show>
      <Show when={!props.loading && !props.failed && props.unreadable > 0}>
        <p class="swap-wizard-note swap-wizard-note--warning" role="status">
          {t('ui.swap.sources.someFailed', { count: props.unreadable })}
        </p>
      </Show>
    </>
  )
}
