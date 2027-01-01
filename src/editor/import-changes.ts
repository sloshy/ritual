import type { LandingArt } from '../changes/deck-changes'
import {
  CATEGORY_ACTIONS,
  isSamePrinting,
  printingTupleOf,
  unhandledChangeAction,
  type ChangeAction,
  type AddChange,
  type ChangeEvent,
  type MoveToChange,
  type PrintingTuple,
  type PrintingTupleWithId,
} from '../changes/change-event'
import { hasSpecificPrinting } from '../card/card-printing'
import { applyConditionUpdate } from '../card/finish-condition'
import type { MessageKey } from '../i18n/messages/en'
import type { MissReason, UnmatchedChange } from '../changes/apply-batch'
import {
  effectiveLabels,
  sameCardLabels,
  type CardLabel,
  type SignedCardLabel,
} from '../card/card-labels'
import { sameCardTags, type CardTag } from '../card/card-tags'
import { replayAssigningIds, type IdReplayOps, type PinLanding } from '../changes/replay-ids'

/**
 * A change from an imported file that could not be applied to the current list:
 * its target card could not be resolved, or its action can never apply to the
 * list's type (a commander action aimed at a flat list).
 */
/**
 * Why a change from a bundle was skipped. Derived from {@link MissReason} so a
 * new engine refusal cannot be added without deciding how imports report it;
 * `no-target` is renamed because the re-targeting step reports it before the
 * engines ever see the change. Each reason names a different fix, so they are
 * never collapsed into one: a `needs-printing` change targets a card that is
 * right there and only needs a printing pinned first.
 */
export type ImportConflictReason = Exclude<MissReason, 'no-target'> | 'target-not-found'

export type ImportConflict = {
  change: ChangeEvent
  reason: ImportConflictReason
}

/** The import-side name for an engine's refusal. */
export function importConflictReason(reason: MissReason): ImportConflictReason {
  return reason === 'no-target' ? 'target-not-found' : reason
}

/**
 * A refused change is reported like any other inapplicable one — under the
 * reason the engine actually gave — so the import summary never counts an
 * edit the list did not take, nor names the wrong fix for it. A placeholder id
 * ({@link provisionalIdAllocator}) the refused change still carries names no
 * line, so it is left out of the report.
 */
export function refusedToConflicts(
  refused: readonly UnmatchedChange<ChangeEvent>[],
): ImportConflict[] {
  return refused.map((item) => ({
    change: withoutProvisionalIds(item.change),
    reason: importConflictReason(item.reason),
  }))
}

/**
 * The message naming each skip reason, shared by every surface that reports a
 * skipped change (the CLI's per-reason breakdown, the admin Import Changes
 * page). One table, so no surface can name a reason the engine did not report —
 * or, as the admin page used to, name one reason for all three.
 */
export const IMPORT_CONFLICT_REASON_KEY = {
  'target-not-found': 'domain.importConflict.targetNotFound',
  'not-applicable': 'domain.importConflict.notApplicable',
  'needs-printing': 'domain.importConflict.needsPrinting',
} as const satisfies Record<ImportConflictReason, MessageKey>

export type RetargetResult = {
  /** The changes re-aimed at the current list's card IDs, in order. */
  retargeted: ChangeEvent[]
  /** Changes dropped because their target card is no longer present. */
  conflicts: ImportConflict[]
}

/**
 * What a re-target learns about the exported ids it has seen, kept by the
 * caller between calls: an import applies a list in several batches (its
 * events interleave with other lists' in time), and a follow-up edit on a copy
 * an earlier batch added, or a later change of a line an earlier batch
 * resolved, can only be found through what that batch learned.
 */
export type RetargetState = {
  /** Exported id → the id this import gave the line an `add` / `move-to` under it created. */
  idMap: Map<number, number>
  /** Exported id → where its card last resolved ({@link Resolution}). */
  resolved: Map<number, Resolution>
  /** Exported id → the card names that resolved to no line under it: a later change of one is a conflict. */
  unresolved: Map<number, Set<string>>
  /** The copy each card name was most recently added as, by an arrival that carried no exported id. */
  addedByName: Map<string, AddedCopy>
}

/** Where an exported id's card resolved in this import. */
export type Resolution = {
  /** The card the resolution was made for: it answers for no other. */
  readonly name: string
  /** The line here, as this batch loaded it (its `&N` and printing), or a copy this import added. */
  readonly line: RetargetLine
  /** The line as the changes of this import that landed on it have left its printing fields. */
  edited?: RetargetLine
}

/**
 * A copy this import added with no exported id: the id it was given (a
 * placeholder until the replay settles it), its card, and the printing it
 * landed with.
 */
export type AddedCopy = RetargetLine

/** A fresh {@link RetargetState}, for a single-batch caller or a new target. */
export function createRetargetState(): RetargetState {
  return {
    idMap: new Map(),
    resolved: new Map(),
    unresolved: new Map(),
    addedByName: new Map(),
  }
}

/**
 * Placeholder ids for the lines an import creates. The re-target cannot know
 * the real `&N` a new line gets: that depends on what the batch removes before
 * it (a released id is reused) and on whether a deck folds the copy onto a line
 * it already has. So it hands out these instead — negative, so none can name a
 * line — and the replay (`replayAssigningIds`, with {@link isProvisionalId})
 * stamps each with the id its line actually gets, in apply order.
 */
export function provisionalIdAllocator(first = -1): () => number {
  let next = first + 1
  return () => --next
}

/** Whether `id` is a {@link provisionalIdAllocator} placeholder. */
export const isProvisionalId = (id: number): boolean => id < 0

/** `change` without the placeholder ids it carries (`cardId`, a pin's `replacesCardId`). */
function withoutProvisionalIds(change: ChangeEvent): ChangeEvent {
  let stripped = change
  if ('cardId' in stripped && stripped.cardId !== undefined && isProvisionalId(stripped.cardId)) {
    const { cardId: _placeholder, ...rest } = stripped
    stripped = rest
  }
  if (
    stripped.action === 'move-to' &&
    stripped.replacesCardId !== undefined &&
    isProvisionalId(stripped.replacesCardId)
  ) {
    const { replacesCardId: _placeholder, ...rest } = stripped
    stripped = rest
  }
  return stripped
}

/**
 * Point the re-target state at the real ids the replay gave its placeholders
 * (`resolved`: placeholder → id, `undefined` for a copy merged onto a line with
 * no id). A placeholder the replay never resolved — its line was not created —
 * is forgotten, so a later batch judges that exported id or card name afresh
 * rather than naming a line that does not exist. The lines the import resolved
 * in the list as loaded carry real ids and stay as they are.
 */
export function settleRetargetState(
  state: RetargetState,
  resolved: ReadonlyMap<number, number | undefined>,
): void {
  const settle = (id: number): number | undefined => (isProvisionalId(id) ? resolved.get(id) : id)
  for (const [exported, id] of state.idMap) {
    const real = settle(id)
    if (real === undefined) state.idMap.delete(exported)
    else state.idMap.set(exported, real)
  }
  for (const [exported, resolution] of state.resolved) {
    const real = settle(resolution.line.cardId)
    if (real === undefined) state.resolved.delete(exported)
    else {
      const { line, edited } = resolution
      state.resolved.set(exported, {
        ...resolution,
        line: { ...line, cardId: real },
        ...(edited === undefined ? {} : { edited: { ...edited, cardId: real } }),
      })
    }
  }
  for (const [name, copy] of state.addedByName) {
    const real = settle(copy.cardId)
    if (real === undefined) state.addedByName.delete(name)
    else state.addedByName.set(name, { ...copy, cardId: real })
  }
}

/** Which line a {@link RetargetLine} is: the `&N` it carries and its card. */
type LineIdentity = { cardId: number; name: string }

/**
 * What a deck line holds beside its printing, as loaded: the copies on it,
 * its label override and its tags. Only a deck's lines carry them (see
 * {@link RetargetParams.joinsLiveLine}).
 */
export type DeckLineHolding = {
  quantity?: number
  labels?: readonly SignedCardLabel[]
  tags?: readonly CardTag[]
}

/**
 * One line of the list an import is aimed at, as the re-aim reads it: the
 * `&N` it carries, its card, and the printing it holds. A line without an id
 * is not listed: no event can name it.
 */
export type RetargetLine = Readonly<PrintingTuple & LineIdentity & DeckLineHolding>

/** A list line as {@link retargetLines} reads it: its id may be absent. */
type ListLine = PrintingTupleWithId & { name: string }

/** The {@link RetargetLine}s of a list's lines, in file order: one for each line that carries an id. */
export function retargetLines(lines: Iterable<ListLine>): RetargetLine[] {
  const out: RetargetLine[] = []
  for (const line of lines) {
    const { cardId, name } = line
    if (cardId !== undefined) out.push({ ...printingTupleOf(line), cardId, name })
  }
  return out
}

type RetargetParams = {
  changes: ChangeEvent[]
  /**
   * The lines of the current list before importing, in file order. A file may
   * hold a number twice; only the first line carrying it is that number's line
   * (the one every reducer finds by id), so a later repeat is no candidate.
   */
  lines: readonly RetargetLine[]
  /**
   * The id for a line an `add` / `move-to` creates — a
   * {@link provisionalIdAllocator} placeholder, which the replay then stamps
   * with the line's real id.
   */
  allocateId: () => number
  /** Carried across batches of the same list; a fresh state when omitted. */
  state?: RetargetState
  /**
   * How the list type lands a pinning `move-to` (`replacesCardId`). On an
   * `append` list (a wanted list) a pin is an arrival like any other, so it is
   * re-targeted as one; otherwise (the default) it pins a line of the list.
   */
  pins?: PinLanding
  /**
   * Whether the list type lands an `add` on the line its `cardId` names
   * (`IdReplayOps.targetsLiveLine`: a deck). There an `add` that records no
   * printing, whose exported id still names a line of its card that this
   * import has not drained, and whose label override and tags are the line's
   * as loaded, joins that line. The lines then carry their
   * {@link DeckLineHolding}.
   */
  joinsLiveLine?: boolean
  /** The list's default labels, against which a join compares labels as the merge rule does. */
  listLabels?: readonly CardLabel[]
}

/**
 * Changes that name no card *line*, so an exported `&N` is nothing to retarget:
 * the section-structural three, plus the category actions. `set-categories` is
 * keyed by card NAME in one list, and an assignment for a name this list does
 * not hold is a harmless no-op the sidecar prunes, never an import conflict.
 * (`rename-category` / `set-category-order` carry no `cardName` at all and would
 * fall through the `cardName === undefined` arm below; they are listed so the
 * three read as one rule.)
 */
const UNTARGETED_ACTIONS = new Set<ChangeAction>([
  'add-section',
  'remove-section',
  'rename-section',
  ...CATEGORY_ACTIONS,
])

/** Whether a line can be the one a change was made on. */
type LineTest = (line: RetargetLine) => boolean

/**
 * What a change says about the line it was made on, beside its id and card
 * name: tests from the strongest to the weakest. A line fits when it passes
 * any of them; the name fallback takes the first test any line passes.
 */
type LineFit = readonly LineTest[]

/** A change that carries the card's name alone: any line of the card is its line. */
const ANY_LINE: LineFit = [() => true]

/** A line that names no printing. */
const namesNoPrinting: LineTest = (line) => !hasSpecificPrinting(line)

/** A line holding exactly `printing`. */
const holdsExactly =
  (printing: PrintingTuple): LineTest =>
  (line) =>
    isSamePrinting(line, printing)

/**
 * A line stored without a finish (or as nonfoil) holding `printing` but for
 * the finish. The public collection bake records a line's display finish (a
 * foil-only printing reads foil with no `[foil]` token) and the admin route's
 * entries read a missing finish as nonfoil without the printing to resolve it,
 * so a recorded foil or etched finish is no evidence against such a line. A
 * line stored foil or etched is never a loose fit.
 */
const holdsLoosely =
  (printing: PrintingTuple): LineTest =>
  (line) =>
    (line.finish ?? 'nonfoil') === 'nonfoil' &&
    isSamePrinting({ ...line, finish: printing.finish }, printing)

/** What `change` says about its line ({@link LineFit}). */
function lineFitOf(change: ChangeEvent): LineFit {
  switch (change.action) {
    case 'remove':
      return hasSpecificPrinting(change) ? [holdsExactly(change), holdsLoosely(change)] : ANY_LINE
    case 'move-from':
      // A copy moved out of a name-only line records the printing picked in
      // the prompt, which the line never held.
      return hasSpecificPrinting(change)
        ? [holdsExactly(change), holdsLoosely(change), namesNoPrinting]
        : ANY_LINE
    case 'move-to':
      // Only a pin reaches the re-aim; it fills a line that names no printing.
      return change.replacesCardId === undefined ? ANY_LINE : [namesNoPrinting]
    case 'set-printing':
      // Its set and collector number are the printing it writes, not the line's.
      return ANY_LINE
    case 'add':
    case 'set-commander':
    case 'unset-commander':
    case 'set-finish':
    case 'set-language':
    case 'set-note':
    case 'set-label':
    case 'add-tag':
    case 'remove-tag':
    case 'set-section':
    case 'add-section':
    case 'remove-section':
    case 'rename-section':
    case 'set-categories':
    case 'rename-category':
    case 'set-category-order':
      return ANY_LINE
    default:
      return unhandledChangeAction(change)
  }
}

/** Whether `line` passes any test of `fit`. */
const fits = (fit: LineFit, line: RetargetLine): boolean => fit.some((test) => test(line))

/**
 * `line` as `change` leaves its printing fields, or undefined when the change
 * writes none of them. `keepsFinish`: the list's reducer keeps a line's finish
 * when a printing write carries none (a collection), rather than writing the
 * absent finish (a deck, a wanted list).
 */
function editedBy(
  change: ChangeEvent,
  line: RetargetLine,
  keepsFinish: boolean,
): RetargetLine | undefined {
  switch (change.action) {
    case 'set-finish':
      return { ...line, finish: change.finish }
    case 'set-language':
      return { ...line, language: change.language }
    case 'set-printing':
    case 'move-to':
      return {
        ...line,
        set: change.set,
        collectorNumber: change.collectorNumber,
        finish: keepsFinish ? (change.finish ?? line.finish) : change.finish,
        condition: applyConditionUpdate(change.condition, line.condition),
        language: change.language ?? line.language,
      }
    default:
      return undefined
  }
}

/** Each number's line: the first line carrying it, as every reducer finds it by id. */
function firstLinePerId(lines: readonly RetargetLine[]): Map<number, RetargetLine> {
  const first = new Map<number, RetargetLine>()
  for (const line of lines) if (!first.has(line.cardId)) first.set(line.cardId, line)
  return first
}

const withCardId = (change: ChangeEvent, cardId: number): ChangeEvent =>
  ({ ...change, cardId }) as ChangeEvent

/**
 * Re-aim an imported change list at the current list's card IDs. The exported IDs
 * come from the source list at export time and rarely match the live list, so:
 *
 * - `add` and `move-to` changes get a fresh ID from `allocateId` (both *create*
 *   an entry in this list, so an exported ID is nothing to target), except in a
 *   deck, below; later
 *   changes that referenced that card by its exported ID are remapped to it. A
 *   second add/move-to naming an exported id already allocated here reuses
 *   that id: the exporting editor put those copies on one line (a deck merges
 *   same-tuple copies), so they share the line here too. An arrival under an
 *   exported id also clears whatever that id had resolved to: the number now
 *   means the new line. An arrival that carries no exported id is remembered
 *   as the copy last added under its card's name (a bundle move recorded on
 *   its source side carries no destination id, so a follow-up edit on the copy
 *   it brought in can only be found that way); one that carries an id is
 *   reached through that id alone. In a deck (`joinsLiveLine`) an `add` that
 *   records no printing (a deck `+` records the line's id, label override and
 *   tags), whose exported id still names a line of its card that the changes
 *   of this call have not drained (removals, moves out and splitting pins
 *   take a copy each, a joined copy adds one), and whose label override and
 *   tags are that line's as loaded (compared as the merge rule compares them),
 *   is not given a fresh id: it keeps the number, the replay lands it on that
 *   line, and the number is remembered as that line for the card, keeping a
 *   resolution that already named that line for the card with what this
 *   import did to it. An arrival that records a printing, and a `move-to`,
 *   always take a fresh id: the replay's merge rule folds such a copy onto a
 *   line of its kind.
 * - every other card change is aimed at the one line it can mean. What the
 *   change records about its line is a {@link LineFit}: a removal the printing
 *   it took (exactly, or loosely: a line stored without a finish also fits a
 *   recorded foil or etched finish), a move out that printing or a line that
 *   names no printing (the printing it records may be a prompt's pick), a pin
 *   a line that names no printing, any other change nothing beyond the card.
 *   Only the first line carrying a number is a candidate for it (a file may
 *   hold a number twice; every reducer finds the first), here and below.
 *   An exported id is not one line across a whole bundle: the exporter's pool
 *   recycles a number once its line leaves, so two changes can carry one
 *   number and mean different cards. So the import remembers, for an exported
 *   id and the card name it was resolved for, the line it resolved to, or that
 *   it resolved to nothing. A change of card N under exported id E then
 *   resolves, after the lines this import added under E:
 *   1. to the line E was remembered as resolving to for N, while that line is
 *      still N's line: an answer an earlier batch made is read as this batch's
 *      line under that id (the file it loaded holds the earlier edits). The
 *      change goes there when it fits that line, or the line as the changes of
 *      this import that landed on it left its printing (a finish, a language,
 *      a printing, a pin converting the line). Otherwise it goes to the copy
 *      this import last added under N with no id, when it fits that copy, and
 *      is a conflict when not. A remembered line that is gone, or whose number
 *      now names another card, is forgotten and the change judged afresh;
 *   2. to a conflict, when E was remembered as resolving to nothing for N. An
 *      arrival of N with no id lifts that for every number: the card may now
 *      be the copy that arrived;
 *   3. otherwise afresh, and the outcome is remembered for (E, N): E is kept
 *      when its line is still card N and fits; else the tests of the fit are
 *      walked in order, each tried first on the copy this import last added
 *      under N, then on N's lines here, and the first test anything passes
 *      decides: the added copy when it passes, else the one line that does (a
 *      conflict when several do). Nothing passing is a conflict.
 *   A change with no exported id is judged as step 3 does from its walk on,
 *   and nothing is remembered. On a flat list (`pins` other than `split`) a
 *   removal or a move out ends its line: for the rest of the call it is no
 *   candidate, no remembered answer, and no added copy, so a later change
 *   under its number means another line (a number this import gave the line
 *   by an arrival still names it, and the replay reports a change aimed there). A copy an earlier batch added is
 *   reached by name only while its id is still that card's line in this
 *   batch's lines.
 *   When nothing resolves, or several lines fit, the change is reported as a
 *   conflict (`target-not-found`) rather than guessed at, silently retargeted
 *   or dropped.
 * - section-structural changes (add/remove/rename-section) and the category
 *   actions (set-categories, rename-category, set-category-order) pass through
 *   unchanged — they name no card line, and a categories assignment for a name
 *   this list does not hold is a no-op rather than a conflict.
 *
 * Known limits (they move with issue #41, the server assigning every new id).
 * A first change that names no printing (a note, a tag) still decides which
 * line its number means when the number names a line of that card here, so a
 * later removal recording another printing that this import did not write
 * onto that line is reported as a conflict rather than moved to its
 * printing's line. The loose finish works one way: the public collection bake
 * records a line's display finish, and the admin route's entries read a
 * missing finish as nonfoil without the printing to resolve it, which is why
 * finish is compared loosely against a nonfoil line; but in the public
 * collection editor a removal recorded in stored form (by the admin or the
 * CLI) for a foil-only printing's line with no finish token fits neither test
 * against the line's display finish, and is reported as a conflict. Two
 * exported numbers can resolve to one line here. Of two arrivals of one name
 * with no id, the later is the one a follow-up reaches. An id carried in
 * `idMap` from an earlier batch is not re-checked against this batch's lines.
 * A settle that forgets a placeholder the replay never created lets a later
 * batch judge that exported id afresh. A printing-less `add` joins a line of
 * its card that holds its number, whatever printing that line holds: a `+` on
 * a deck line records the line's id, label override and tags and no printing,
 * so a number recycled here to another line of the same card, with the same
 * labels and tags, takes the copy. A `+` whose recorded labels or tags are not
 * the line's as loaded (made while the line's labels or tags differed, even
 * when that edit was later taken back) is not joined: it lands as a copy of
 * its own (merged by the replay's merge rule or started as a line), and later
 * changes under that number then follow the copy's own line. The drain count
 * reads a line's quantity as loaded and cannot see a copy a placeholder
 * arrival merges onto the line at replay, so a `+` after such a merge and a
 * take can be left unjoined (it lands as it did before the join existed).
 *
 * Pure and deterministic given the same inputs, so it is unit-tested directly.
 */
export function retargetImportedChanges(params: RetargetParams): RetargetResult {
  const { changes, allocateId } = params
  const lineById = firstLinePerId(params.lines)
  const { idMap, resolved, unresolved, addedByName } = params.state ?? createRetargetState()
  // A flat list's removal or move out takes its line away (a deck's may only
  // take one copy of it).
  const flat = params.pins === 'in-place' || params.pins === 'append'
  const keepsFinish = params.pins === 'in-place'
  /** The lines a flat removal or move out of this call ended: the next batch reloads the lines. */
  const ended = new Set<number>()
  /** The copies this call added: their ids name no line of this batch's lines yet. */
  const arrivedHere = new Set<AddedCopy>()
  /** Whether `line` is a copy an arrival of this call (or of an unsettled earlier one) created. */
  const isArrival = (line: RetargetLine): boolean =>
    arrivedHere.has(line) || isProvisionalId(line.cardId)
  const retargeted: ChangeEvent[] = []
  const conflicts: ImportConflict[] = []

  /**
   * Per loaded deck line (`&N`), the copies the changes of this call took off
   * it less the copies they joined onto it. A line whose count reaches its
   * quantity is drained: no `add` joins it (it stays a candidate for every
   * other change). The next batch reloads the lines.
   */
  const taken = new Map<number, number>()
  const take = (cardId: number, copies: number): void => {
    taken.set(cardId, (taken.get(cardId) ?? 0) + copies)
  }
  const isDrained = (line: RetargetLine): boolean =>
    line.quantity !== undefined && (taken.get(line.cardId) ?? 0) >= line.quantity

  /** This batch's line under `cardId`, unless a change of this call ended it. */
  const lineAt = (cardId: number): RetargetLine | undefined =>
    ended.has(cardId) ? undefined : lineById.get(cardId)

  /**
   * The copy this import last added under `cardName`, while it can still be
   * reached: not ended by this call, and, once an earlier batch settled it to
   * a real id, still that card's line in this batch's lines (else forgotten).
   */
  const addedCopyOf = (cardName: string): AddedCopy | undefined => {
    const copy = addedByName.get(cardName)
    if (copy === undefined || ended.has(copy.cardId)) return undefined
    if (isArrival(copy) || lineAt(copy.cardId)?.name === cardName) return copy
    addedByName.delete(cardName)
    return undefined
  }

  /**
   * The line a change of `cardName` that records `fit` means, by the tests of
   * the fit in order: each tried on the copy this import last added under the
   * name, then on the card's lines here; the first test anything passes
   * decides. Undefined when no test picks a line or the deciding one picks
   * several lines here.
   */
  const walkFit = (cardName: string, fit: LineFit): RetargetLine | undefined => {
    const addedCopy = addedCopyOf(cardName)
    const named = [...lineById.values()].filter(
      (line) => line.name === cardName && !ended.has(line.cardId),
    )
    for (const test of fit) {
      if (addedCopy !== undefined && test(addedCopy)) return addedCopy
      const [only, ...others] = named.filter(test)
      if (only !== undefined) return others.length === 0 ? only : undefined
    }
    return undefined
  }

  /** Step 3: the line a change under `exportedId` means, judged afresh. */
  const judge = (cardName: string, exportedId: number, fit: LineFit): RetargetLine | undefined => {
    const line = lineAt(exportedId)
    if (line !== undefined && line.name === cardName && fits(fit, line)) return line
    return walkFit(cardName, fit)
  }

  /**
   * Step 1: the line a remembered resolution answers with, `'judge'` when it
   * no longer can (it is forgotten), or undefined for a conflict. A resolution
   * an earlier batch made is read against this batch's line under its id: the
   * file the batch loaded already holds that batch's edits.
   */
  const fromResolution = (
    exportedId: number,
    remembered: Resolution,
    fit: LineFit,
  ): RetargetLine | 'judge' | undefined => {
    const { name } = remembered
    let resolution = remembered
    if (!isArrival(remembered.line)) {
      const current = lineAt(remembered.line.cardId)
      if (current?.name !== name) {
        resolved.delete(exportedId)
        return 'judge'
      }
      if (current !== remembered.line) {
        resolution = { name, line: current }
        resolved.set(exportedId, resolution)
      }
    } else if (ended.has(remembered.line.cardId)) {
      resolved.delete(exportedId)
      return 'judge'
    }
    const { line, edited } = resolution
    if (fits(fit, line) || (edited !== undefined && fits(fit, edited))) return line
    // The card may have arrived again since: an arrival with no id makes what
    // is remembered for its card provisional.
    const addedCopy = addedCopyOf(name)
    return addedCopy !== undefined && fits(fit, addedCopy) ? addedCopy : undefined
  }

  /** Where a change aimed at an existing line resolves here, or undefined (a conflict). */
  const resolveExisting = (
    cardName: string,
    exportedId: number | undefined,
    fit: LineFit,
  ): number | undefined => {
    if (exportedId === undefined) return walkFit(cardName, fit)?.cardId
    const mapped = idMap.get(exportedId)
    if (mapped !== undefined) return mapped
    const remembered = resolved.get(exportedId)
    if (remembered !== undefined && remembered.name === cardName) {
      const answer = fromResolution(exportedId, remembered, fit)
      if (answer !== 'judge') return answer?.cardId
    }
    const unresolvedNames = unresolved.get(exportedId)
    if (unresolvedNames?.has(cardName)) return undefined
    const line = judge(cardName, exportedId, fit)
    if (line !== undefined) resolved.set(exportedId, { name: cardName, line })
    else if (unresolvedNames !== undefined) unresolvedNames.add(cardName)
    else unresolved.set(exportedId, new Set([cardName]))
    return line?.cardId
  }

  /**
   * What landing `change` on `target` does. A flat removal or move out ends
   * the line: no answer of this call names it again. Any other change that
   * lands on the line its exported id resolved to leaves that line's printing
   * as the change writes it ({@link Resolution.edited}).
   */
  const landed = (
    change: ChangeEvent,
    cardName: string,
    exportedId: number | undefined,
    target: number,
  ): void => {
    if (flat && (change.action === 'remove' || change.action === 'move-from')) {
      ended.add(target)
      for (const [exported, resolution] of resolved) {
        if (resolution.line.cardId === target) resolved.delete(exported)
      }
      for (const [name, copy] of addedByName) {
        if (copy.cardId === target) addedByName.delete(name)
      }
      // `idMap` is left alone: a later change under an exported id this import
      // gave the ended line stays aimed at it, so the replay drops and reports
      // it rather than the change landing by name on another line of the card.
      return
    }
    if (exportedId === undefined) return
    const resolution = resolved.get(exportedId)
    if (resolution?.name !== cardName || resolution.line.cardId !== target) return
    const edited = editedBy(change, resolution.edited ?? resolution.line, keepsFinish)
    if (edited !== undefined) resolution.edited = edited
  }

  /**
   * Record what an `add` / `move-to` landing as `cardId` says: under an
   * exported id, that the number now means the new line; with none, the copy
   * last added under its name, which no number's "resolved to nothing" for
   * that card holds against any longer.
   */
  const recordArrival = (change: AddChange | MoveToChange, cardId: number): void => {
    if (change.cardId === undefined) {
      const copy: AddedCopy = { ...printingTupleOf(change), cardId, name: change.cardName }
      addedByName.set(change.cardName, copy)
      arrivedHere.add(copy)
      for (const names of unresolved.values()) names.delete(change.cardName)
      return
    }
    idMap.set(change.cardId, cardId)
    resolved.delete(change.cardId)
    unresolved.delete(change.cardId)
  }

  /**
   * The line an `add` joins under `exportedId`, where the list type lands a
   * copy on the line its id names ({@link RetargetParams.joinsLiveLine}): the
   * add records no printing (a deck `+` records the line's id, label override
   * and tags), the number still names a line of the same card here that this
   * call has not drained, and the add's labels and tags are that line's as
   * loaded, compared as the merge rule compares them.
   */
  const joinedLine = (change: AddChange, exportedId: number): RetargetLine | undefined => {
    if (params.joinsLiveLine !== true || hasSpecificPrinting(change)) return undefined
    const line = lineAt(exportedId)
    // A line that arrives without its holding cannot be judged: it is not joined.
    if (line === undefined || line.quantity === undefined) return undefined
    if (line.name !== change.cardName || isDrained(line)) return undefined
    const { listLabels } = params
    const sameLabels = sameCardLabels(
      effectiveLabels(line.labels, listLabels),
      effectiveLabels(change.labels, listLabels),
    )
    return sameLabels && sameCardTags(line.tags, change.tags) ? line : undefined
  }

  for (const change of changes) {
    if (
      change.action === 'move-to' &&
      change.replacesCardId !== undefined &&
      params.pins !== 'append'
    ) {
      // A copy pinning a name-only line targets an existing line, so the
      // pinned id resolves like an edit's; the landing id is the pinned line
      // itself when the copy converts it in place, else a fresh one as for an add.
      const pinned = resolveExisting(change.cardName, change.replacesCardId, lineFitOf(change))
      if (pinned === undefined) {
        conflicts.push({ change, reason: 'target-not-found' })
        continue
      }
      const inPlace = change.cardId === change.replacesCardId
      // A split pin leaves its line name-only; a pin that converts the line
      // writes its printing there.
      if (inPlace || params.pins === 'in-place') {
        landed(change, change.cardName, change.replacesCardId, pinned)
      } else {
        take(pinned, 1)
      }
      const mapped = change.cardId === undefined ? undefined : idMap.get(change.cardId)
      const newId = inPlace ? pinned : (mapped ?? allocateId())
      recordArrival(change, newId)
      retargeted.push({ ...change, cardId: newId, replacesCardId: pinned })
      continue
    }

    if (change.action === 'add' || change.action === 'move-to') {
      // A pin on an `append` list lands here too, keeping its exported
      // `replacesCardId`: the decoder requires it beside a `replacement`, and
      // the wanted reducer never reads it.
      const exportedId = change.cardId
      const mapped = exportedId === undefined ? undefined : idMap.get(exportedId)
      const joined =
        change.action === 'add' && exportedId !== undefined && mapped === undefined
          ? joinedLine(change, exportedId)
          : undefined
      if (joined !== undefined && exportedId !== undefined) {
        // The copy keeps its id, and the replay lands it on that line. A
        // resolution that already names the line for the card is kept, with
        // what this import did to the line.
        const prior = resolved.get(exportedId)
        if (prior?.name !== change.cardName || prior.line.cardId !== joined.cardId) {
          resolved.set(exportedId, { name: change.cardName, line: joined })
        }
        unresolved.get(exportedId)?.delete(change.cardName)
        take(joined.cardId, -1)
        retargeted.push(change)
        continue
      }
      const newId = mapped ?? allocateId()
      recordArrival(change, newId)
      retargeted.push(withCardId(change, newId))
      continue
    }

    if (UNTARGETED_ACTIONS.has(change.action)) {
      retargeted.push(change)
      continue
    }

    const cardName = 'cardName' in change ? change.cardName : undefined
    const exportedId = 'cardId' in change ? change.cardId : undefined
    if (cardName === undefined) {
      retargeted.push(change)
      continue
    }

    const target = resolveExisting(cardName, exportedId, lineFitOf(change))
    if (target === undefined) {
      conflicts.push({ change, reason: 'target-not-found' })
      continue
    }
    landed(change, cardName, exportedId, target)
    if (change.action === 'remove' || change.action === 'move-from') take(target, 1)
    retargeted.push(target === exportedId ? change : withCardId(change, target))
  }

  return { retargeted, conflicts }
}

type ListImportParams<TData> = {
  /** The list as loaded — the baseline the changes replay over. */
  data: TData
  changes: ChangeEvent[]
  /** The lines of `data` that carry an id (see {@link RetargetParams.lines}). */
  lines: readonly RetargetLine[]
  /** The list type's reducer and id rules — the save route's own. */
  ops: IdReplayOps<TData>
  /** Carried across batches of the same list; a fresh state when omitted. */
  state?: RetargetState
  /** The list's default labels, handed to every apply and merge probe. */
  listLabels?: readonly CardLabel[]
  /** The custom art a deck's merge probe judges copies by; none when omitted. */
  art?: LandingArt
  /**
   * Keep a placeholder on every line the import starts, counted down from this
   * one, instead of giving it an id: for an editor, whose new lines are numbered by
   * the save.
   */
  firstPlaceholder?: number
}

/** What {@link importIntoList} produced. */
export type ListImport<TData> = {
  /** The list with every applicable change replayed. */
  data: TData
  /** The changes that applied, re-aimed, each new line stamped with its id (or its placeholder, when kept). */
  applied: ChangeEvent[]
  /** The re-target's conflicts, then the changes the reducer refused. */
  conflicts: ImportConflict[]
}

/**
 * Bring an imported change list onto a list: re-target it at the list's card
 * IDs, giving each line it creates a placeholder id, then replay it with the
 * list type's reducer (`replayAssigningIds`), which gives each new line the id
 * the card-id rule says it gets at that point in the batch — a line removed
 * earlier has released its id, and a deck copy that merges onto a line takes
 * that line's id. The re-target state follows the real ids, so a later batch's
 * reference to a copy this one added resolves.
 *
 * Retargeting only guarantees the target *card* resolves; a change can still
 * miss at apply time (an `unset-commander` on a card outside the commander
 * section, a commander action aimed at a flat list). Those are reported as
 * conflicts and left out of `applied`, so a save names only real edits. The
 * one protocol both the admin import route and an editor's import use.
 */
export function importIntoList<TData>(params: ListImportParams<TData>): ListImport<TData> {
  const state = params.state ?? createRetargetState()
  const { retargeted, conflicts } = retargetImportedChanges({
    changes: params.changes,
    lines: params.lines,
    allocateId: provisionalIdAllocator(params.firstPlaceholder),
    state,
    pins: params.ops.pins,
    joinsLiveLine: params.ops.targetsLiveLine,
    listLabels: params.listLabels,
  })
  const replayed = replayAssigningIds(params.data, retargeted, params.ops, {
    listLabels: params.listLabels,
    isProvisional: isProvisionalId,
    liveLinesOnly: true,
    keepPlaceholders: params.firstPlaceholder !== undefined,
    ...(params.art === undefined ? {} : { art: params.art }),
  })
  settleRetargetState(state, replayed.resolved)
  const missed = new Set(replayed.unmatched.map((item) => item.change))
  return {
    data: replayed.data,
    applied: replayed.changes.filter((change) => !missed.has(change)),
    conflicts: [...conflicts, ...refusedToConflicts(replayed.unmatched)],
  }
}
