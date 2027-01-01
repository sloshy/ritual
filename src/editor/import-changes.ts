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
import { effectiveLabels, type CardLabel, type SignedCardLabel } from '../card/card-labels'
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
 * engines ever see the change, and covers an arrival whose line is another's. Each reason names a different fix, so they are
 * never collapsed into one: a `needs-printing` change targets a card that is
 * right there and only needs a printing pinned first.
 */
export type ImportConflictReason =
  Exclude<MissReason, 'no-target' | 'not-its-line'> | 'target-not-found'

export type ImportConflict = {
  change: ChangeEvent
  reason: ImportConflictReason
}

/** The import-side name for an engine's refusal. */
export function importConflictReason(reason: MissReason): ImportConflictReason {
  return reason === 'no-target' || reason === 'not-its-line' ? 'target-not-found' : reason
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
  /**
   * The placeholders of copies that may fold onto an identical line: the file did
   * not number them as lines of their own.
   */
  mayFold: ReadonlySet<number>
}

/**
 * What a re-target learns about the exported ids it has seen, kept by the
 * caller between calls: an import applies a list in several batches (its
 * events interleave with other lists' in time), and a follow-up edit on a copy
 * an earlier batch added, or a later change of a line an earlier batch
 * resolved, can only be found through what that batch learned.
 */
export type RetargetState = {
  /** Exported id → the one line it means here, or `'gone'` once it means none. */
  aims: Map<number, Aim | 'gone'>
  /** The ids of the lines this import started: no positive exported id means one it was not given to. */
  made: Set<number>
  /** The copy each card name was most recently added as, by an arrival that carried no exported id. */
  addedByName: Map<string, AddedCopy>
  /** What the whole file says of this list's numbers; of one call's changes when the caller has no more. */
  readonly file?: FileNumbers
}

/**
 * What a change file says about the lines of one list, over all its changes: a
 * number means one line throughout, so each change is judged by all of them.
 */
export type FileNumbers = {
  /** The card each `&N` names. */
  readonly names: ReadonlyMap<number, string>
  /** The first printing recorded under each number whose line the file never gives another. */
  readonly recorded: ReadonlyMap<number, PrintingRecord>
  /**
   * The numbers whose line the file gives another printing. Only the last such edit
   * is kept, after the changes made under the earlier ones, so what those record of
   * the line's printing need not be what it holds here.
   */
  readonly reprinted: ReadonlySet<number>
  /** The numbers whose line the file gives a finish or a language: the same, of those two. */
  readonly refinished: ReadonlySet<number>
  /** The numbers whose labels the file sets. */
  readonly relabelled: ReadonlySet<number>
  /** The cards one of whose lines the file edits otherwise than by a copy. */
  readonly edited: ReadonlySet<string>
}

/** The changes that record the printing of the line they were made on. */
type PrintingRecord = Extract<ChangeEvent, { action: 'remove' | 'move-from' | 'add' }>

/** Read {@link FileNumbers} off one list's changes. */
export function fileNumbersOf(changes: readonly ChangeEvent[]): FileNumbers {
  const names = new Map<number, string>()
  const recorded = new Map<number, PrintingRecord>()
  const reprinted = new Set<number>()
  const refinished = new Set<number>()
  const relabelled = new Set<number>()
  const edited = new Set<string>()
  for (const change of changes) {
    if (UNTARGETED_ACTIONS.has(change.action) || !('cardName' in change)) continue
    const pinned = change.action === 'move-to' ? change.replacesCardId : undefined
    for (const id of ['cardId' in change ? change.cardId : undefined, pinned]) {
      if (id !== undefined && !names.has(id)) names.set(id, change.cardName)
    }
    switch (change.action) {
      case 'remove':
      case 'move-from':
      case 'add':
        if (change.cardId !== undefined && hasSpecificPrinting(change)) {
          if (!recorded.has(change.cardId)) recorded.set(change.cardId, change)
        }
        continue
      case 'move-to':
        if (pinned === undefined || pinned !== change.cardId) continue
        reprinted.add(pinned)
        break
      case 'set-printing':
        if (change.cardId !== undefined) reprinted.add(change.cardId)
        break
      case 'set-finish':
      case 'set-language':
        if (change.cardId !== undefined) refinished.add(change.cardId)
        break
      case 'set-label':
        if (change.cardId !== undefined) relabelled.add(change.cardId)
        break
      default:
    }
    edited.add(change.cardName)
  }
  for (const id of reprinted) recorded.delete(id)
  return { names, recorded, reprinted, refinished, relabelled, edited }
}

/** The line an exported id means here. */
export type Aim = {
  /** The line as this batch loaded it, or as the copy that started it arrived. */
  readonly line: RetargetLine
  /** The id was given to a copy this import added: every change under it is that copy's. */
  readonly arrived: boolean
  /** The line as the changes of this import that landed on it have left its printing. */
  edited?: RetargetLine
}

/**
 * A copy this import added with no exported id: the id it was given (a
 * placeholder until the replay settles it), its card, and the printing it
 * landed with.
 */
export type AddedCopy = RetargetLine

/**
 * A fresh {@link RetargetState}, for a single-batch caller or a new target.
 * `changes`: every change the file has for the list, for a caller that applies
 * them in several batches.
 */
export function createRetargetState(changes?: readonly ChangeEvent[]): RetargetState {
  return {
    aims: new Map(),
    made: new Set(),
    addedByName: new Map(),
    ...(changes === undefined ? {} : { file: fileNumbersOf(changes) }),
  }
}

/**
 * Placeholder ids for the lines an import creates, counted down from `first`:
 * negative, so none can name a line of the file. Only the save numbers a line
 * (`ListSaveResponse.assignedIds`). They are the import's own and not the
 * file's: a list may already hold placeholders, as an editor's does.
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
 * Point the re-target state at what its lines are called now: `idNow` answers the
 * id of the line `cardId` named, or undefined when that line is gone. An exported
 * id whose line is gone means nothing from then on, whatever line the number is
 * given to next.
 */
export function settleRetargetState(
  state: RetargetState,
  idNow: (cardId: number) => number | undefined,
): void {
  for (const [exported, aim] of state.aims) {
    if (aim === 'gone') continue
    const cardId = idNow(aim.line.cardId)
    if (cardId === undefined) {
      state.aims.set(exported, 'gone')
      continue
    }
    const { line, edited } = aim
    state.aims.set(exported, {
      ...aim,
      line: { ...line, cardId },
      ...(edited === undefined ? {} : { edited: { ...edited, cardId } }),
    })
  }
  const made = [...state.made].flatMap((id) => idNow(id) ?? [])
  state.made.clear()
  for (const id of made) state.made.add(id)
  for (const [name, copy] of state.addedByName) {
    const cardId = idNow(copy.cardId)
    if (cardId === undefined) state.addedByName.delete(name)
    else state.addedByName.set(name, { ...copy, cardId })
  }
}

/** Which line a {@link RetargetLine} is: the `&N` it carries and its card. */
type LineIdentity = { cardId: number; name: string }

/**
 * The copies on a deck line, as loaded. Only a deck's lines carry it (see
 * {@link RetargetParams.joinsLiveLine}).
 */
export type DeckLineHolding = { quantity?: number }

/**
 * One line of the list an import is aimed at, as the re-aim reads it: the
 * `&N` it carries, its card, and the printing it holds. A line without an id
 * is not listed: no event can name it.
 */
export type RetargetLine = Readonly<
  PrintingTuple & LineIdentity & DeckLineHolding & { labels?: readonly SignedCardLabel[] }
>

/** A list line as {@link retargetLines} reads it: its id may be absent. */
type ListLine = PrintingTupleWithId & { name: string; labels?: readonly SignedCardLabel[] }

/** The {@link RetargetLine}s of a list's lines, in file order: one for each line that carries an id. */
export function retargetLines(lines: Iterable<ListLine>): RetargetLine[] {
  const out: RetargetLine[] = []
  for (const line of lines) {
    const { cardId, name, labels } = line
    if (cardId === undefined) continue
    out.push({
      ...printingTupleOf(line),
      cardId,
      name,
      ...(labels === undefined ? {} : { labels }),
    })
  }
  return out
}

export type RetargetParams = {
  changes: ChangeEvent[]
  /**
   * The lines of the current list before importing, in file order. A file may
   * hold a number twice; only the first line carrying it is that number's line
   * (the one every reducer finds by id), so a later repeat is no candidate.
   */
  lines: readonly RetargetLine[]
  /**
   * The id for a line an `add` / `move-to` creates: a
   * {@link provisionalIdAllocator} placeholder.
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
   * (`IdReplayOps.targetsLiveLine`: a deck). There a copy joins the line its
   * exported id means while that line has a copy left. The lines then carry their
   * {@link DeckLineHolding}.
   */
  joinsLiveLine?: boolean
  /** The list's default labels, which say whether a line is a proxy. */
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

/**
 * What `change` says about its line when the line's finish may have been changed
 * around it: the set and collector number alone. In a deck that is always so, for
 * a finish changed and changed back leaves no trace in the file.
 */
function samePrintingFitOf(change: ChangeEvent): LineFit {
  if (change.action !== 'add' && change.action !== 'remove') {
    if (change.action !== 'move-from' && change.action !== 'move-to') return ANY_LINE
    if (change.action === 'move-to' && change.replacesCardId !== undefined) return [namesNoPrinting]
  }
  if (!hasSpecificPrinting(change)) return ANY_LINE
  const samePrinting: LineTest = (line) => isSamePrinting(printingOnly(line), printingOnly(change))
  return change.action === 'move-from' ? [samePrinting, namesNoPrinting] : [samePrinting]
}

/** A printing's set and collector number alone. */
const printingOnly = ({ set, collectorNumber }: PrintingTuple): PrintingTuple => ({
  set,
  collectorNumber,
})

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
      // A pin fills a line that names no printing.
      if (change.replacesCardId !== undefined) return [namesNoPrinting]
      return hasSpecificPrinting(change) ? [holdsExactly(change), holdsLoosely(change)] : ANY_LINE
    case 'set-printing':
      // Its set and collector number are the printing it writes, not the line's.
      return ANY_LINE
    case 'add':
      return hasSpecificPrinting(change) ? [holdsExactly(change), holdsLoosely(change)] : ANY_LINE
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
 * `line` as `change` leaves its printing fields, or undefined
 * when the change writes none of them. `keepsFinish`: the list's reducer keeps a line's finish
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
 * Re-aim an imported change list at the current list's card IDs. In a change
 * file a number means one line of its list throughout: a positive one a line the
 * exported list held, a negative one a line the session added. The list here may
 * have changed since, so:
 *
 * - `add` and `move-to` changes get a fresh ID from `allocateId`, and the
 *   exported id they carry means that line from then on. A deck arrival under an
 *   id already given to a copy of its card shares that copy's line. An arrival
 *   that carries no id is remembered as the copy last added under its card's name,
 *   for a change that carries none either (a hand-written file). In a deck, an
 *   arrival under the number of a line that is here is a copy for that line, and
 *   the number keeps meaning it (looked up as in 2 below, but by its own number
 *   alone when the arrival records no printing): the copy joins it while it has a
 *   copy left (`joinsLiveLine`). Any other copy takes a
 *   fresh ID. One the file numbers as a new line is one here too, whatever it
 *   looks like: an edit of it must not reach the line beside it. The rest fold onto
 *   an identical line by the replay's merge rule, unless the file edits a line of
 *   the card ({@link RetargetResult.mayFold}). The save combines identical lines.
 * - every other card change is aimed at the one line it can mean. What the
 *   change records about its line is a {@link LineFit}: a removal the printing
 *   it took (exactly, or loosely: a line stored without a finish also fits a
 *   recorded foil or etched finish), a move out that printing or a line that
 *   names no printing (the printing it records may be a prompt's pick), a pin
 *   a line that names no printing, any other change nothing beyond the card.
 *   Only the first line carrying a number is a candidate for it (a file may
 *   hold a number twice; every reducer finds the first), here and below.
 *   1. An exported id that means a copy this import added is that copy's. One
 *      that means a line here goes there when the change fits that line, or the
 *      line as the changes of this import that landed on it left it, and is a
 *      conflict when not. One whose line is gone is a conflict.
 *   2. A positive id seen for the first time keeps its number when that line is
 *      still the card and fits what the whole file records under the number
 *      ({@link FileNumbers}): in a deck its set and collector number, unless the
 *      file gives the line another printing. Otherwise the tests of the fit are
 *      walked in order over the card's lines here, and the first test anything
 *      passes decides: the one line that does, or a conflict when several do, or
 *      when that line is another number's. What it came to is what the id means
 *      for the rest of the import. A line this import added is never the answer,
 *      even under that number: the file calls those by a number of their own.
 *   3. A negative id no arrival carried is a conflict.
 *   4. A change with no id is judged by the walk alone, each test tried first on
 *      the copy this import last added under the name, and nothing is remembered.
 *   When nothing resolves, or several lines fit, the change is reported as a
 *   conflict (`target-not-found`) rather than guessed at, silently retargeted
 *   or dropped.
 * - section-structural changes (add/remove/rename-section) and the category
 *   actions (set-categories, rename-category, set-category-order) pass through
 *   unchanged — they name no card line, and a categories assignment for a name
 *   this list does not hold is a no-op rather than a conflict.
 *
 * Known limits. A deck line given another printing and then its first one again
 * leaves no trace of it in the file, so a copy moved out or added between the two
 * no longer fits the line. The loose finish works one way: the public collection bake
 * records a line's display finish, and the admin route's entries read a
 * missing finish as nonfoil without the printing to resolve it, which is why
 * finish is compared loosely against a nonfoil line; but in the public
 * collection editor a removal recorded in stored form (by the admin or the
 * CLI) for a foil-only printing's line with no finish token fits neither test
 * against the line's display finish, and is reported as a conflict. A number given
 * here to another line of the same card takes a change that records no printing.
 * Of two arrivals of one name
 * with no id, the later is the one a follow-up reaches. The drain count
 * reads a line's quantity as loaded and cannot see a copy a placeholder
 * arrival merges onto the line at replay, so a `+` after such a merge and a
 * take can be left unjoined: it lands as a copy of its own.
 *
 * Pure and deterministic given the same inputs, so it is unit-tested directly.
 */
export function retargetImportedChanges(params: RetargetParams): RetargetResult {
  const { changes } = params
  const lineById = firstLinePerId(params.lines)
  const {
    aims,
    made,
    addedByName,
    file = fileNumbersOf(changes),
  } = params.state ?? createRetargetState()
  // A flat list's removal or move out takes its line away (a deck's may only
  // take one copy of it).
  const flat = params.pins === 'in-place' || params.pins === 'append'
  const keepsFinish = params.pins === 'in-place'
  /** The lines a flat removal or move out of this call ended: the next batch reloads the lines. */
  const ended = new Set<number>()
  const retargeted: ChangeEvent[] = []
  const conflicts: ImportConflict[] = []
  const mayFold = new Set<number>()

  // Another list's save may have moved lines out since the last batch: what meant
  // one of them means nothing now, before its number can go to a new line.
  for (const [exported, aim] of aims) {
    if (aim === 'gone') continue
    const current = lineById.get(aim.line.cardId)
    if (current?.name !== aim.line.name) aims.set(exported, 'gone')
    // The file this batch loaded already holds the earlier batches' edits.
    else aims.set(exported, { line: current, arrived: aim.arrived })
  }
  for (const id of made) if (!lineById.has(id)) made.delete(id)
  /** The numbers each line here is meant by: {@link aims} the other way round. */
  const meantBy = new Map<number, Set<number>>()
  const aimAt = (exportedId: number, aim: Aim | 'gone'): void => {
    const before = aims.get(exportedId)
    if (before !== undefined && before !== 'gone') {
      meantBy.get(before.line.cardId)?.delete(exportedId)
    }
    aims.set(exportedId, aim)
    if (aim === 'gone') return
    const numbers = meantBy.get(aim.line.cardId) ?? new Set()
    meantBy.set(aim.line.cardId, numbers.add(exportedId))
  }
  for (const [exported, aim] of aims) aimAt(exported, aim)
  /** The list's own lines of each card: none this import added. */
  const heldByName = new Map<string, RetargetLine[]>()
  for (const line of lineById.values()) {
    if (made.has(line.cardId)) continue
    const named = heldByName.get(line.name)
    if (named === undefined) heldByName.set(line.name, [line])
    else named.push(line)
  }
  for (const [name, copy] of addedByName) {
    if (lineById.get(copy.cardId)?.name !== name) addedByName.delete(name)
  }

  const startLine = (): number => {
    const cardId = params.allocateId()
    made.add(cardId)
    return cardId
  }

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

  /** What the line under `exportedId` is asked by `change`, or by what the file records when it says nothing. */
  const ownFitOf = (exportedId: number, change: ChangeEvent | undefined): LineFit => {
    const pins = change?.action === 'move-to' && change.replacesCardId !== undefined
    if (!flat && !pins && file.reprinted.has(exportedId)) return ANY_LINE
    const fitOf = flat && !file.refinished.has(exportedId) ? lineFitOf : samePrintingFitOf
    const fit = change === undefined ? ANY_LINE : fitOf(change)
    const record = file.recorded.get(exportedId)
    return fit === ANY_LINE && record !== undefined ? fitOf(record) : fit
  }

  /** Whether a number of the file other than `exportedId` means `line`. */
  const belongsToAnother = (line: RetargetLine, exportedId: number): boolean => {
    for (const other of meantBy.get(line.cardId) ?? []) if (other !== exportedId) return true
    return (
      line.cardId !== exportedId &&
      file.names.get(line.cardId) === line.name &&
      aims.get(line.cardId) === undefined &&
      fits(ownFitOf(line.cardId, undefined), line)
    )
  }

  /**
   * The line a change of `cardName` that records `fit` means, by the tests of
   * the fit in order: each tried on `added` when there is one, then on
   * `lines`; the first test anything passes decides. Undefined when
   * no test picks a line or the deciding one picks several.
   */
  const walkFit = (
    cardName: string,
    fit: LineFit,
    lines: readonly RetargetLine[],
    added?: AddedCopy,
  ): RetargetLine | undefined => {
    const named = lines.filter((line) => line.name === cardName && !ended.has(line.cardId))
    for (const test of fit) {
      if (added !== undefined && test(added)) return added
      const [only, ...others] = named.filter(test)
      if (only !== undefined) return others.length === 0 ? only : undefined
    }
    return undefined
  }

  /** The line a positive `exportedId` seen for the first time means: one the list held. */
  const judge = (
    change: ChangeEvent,
    cardName: string,
    exportedId: number,
  ): RetargetLine | undefined => {
    const own = made.has(exportedId) ? undefined : lineById.get(exportedId)
    if (own?.name === cardName && fits(ownFitOf(exportedId, change), own)) {
      return ended.has(exportedId) ? undefined : own
    }
    const record = file.recorded.get(exportedId)
    const says = lineFitOf(change) === ANY_LINE && record !== undefined ? record : change
    // A proxy is never a real card, nor a real card a proxy.
    const proxy =
      (says.action === 'remove' || says.action === 'move-from') &&
      !file.relabelled.has(exportedId) &&
      says.labels?.includes('proxy') === true
    const named = heldByName.get(cardName) ?? []
    const held = proxy ? named.filter(isProxy) : named
    const fit = (file.refinished.has(exportedId) ? samePrintingFitOf : lineFitOf)(says)
    const line = walkFit(cardName, fit, held)
    return line === undefined || belongsToAnother(line, exportedId) ? undefined : line
  }
  const isProxy = (line: RetargetLine): boolean =>
    effectiveLabels(line.labels, params.listLabels).includes('proxy')

  /** The line `change`, of `cardName` under `exportedId`, means here, or undefined (a conflict). */
  const resolveExisting = (
    change: ChangeEvent,
    cardName: string,
    exportedId: number | undefined,
  ): RetargetLine | undefined => {
    if (exportedId === undefined) {
      const lines = [...lineById.values()]
      return walkFit(cardName, lineFitOf(change), lines, addedByName.get(cardName))
    }
    const aim = aims.get(exportedId)
    if (aim === 'gone') return undefined
    if (aim !== undefined) {
      const { line, edited, arrived } = aim
      if (line.name !== cardName) return undefined
      const fit = ownFitOf(exportedId, change)
      return arrived || fits(fit, line) || (edited !== undefined && fits(fit, edited))
        ? line
        : undefined
    }
    if (isProvisionalId(exportedId)) return undefined
    const line = judge(change, cardName, exportedId)
    aimAt(exportedId, line === undefined ? 'gone' : { line, arrived: false })
    return line
  }

  /**
   * What landing `change` on `target` does. A flat removal or move out ends
   * the line: no answer of this import names it again. Any other change that
   * lands on the line its exported id means leaves that line as the change
   * writes it ({@link Aim.edited}).
   */
  const landed = (change: ChangeEvent, exportedId: number | undefined, target: number): void => {
    if (flat && (change.action === 'remove' || change.action === 'move-from')) {
      ended.add(target)
      for (const exported of meantBy.get(target) ?? []) aims.set(exported, 'gone')
      meantBy.delete(target)
      if (addedByName.get(change.cardName)?.cardId === target) {
        addedByName.delete(change.cardName)
      }
      return
    }
    const aim = exportedId === undefined ? undefined : aims.get(exportedId)
    if (aim === undefined || aim === 'gone') return
    const edited = editedBy(change, aim.edited ?? aim.line, keepsFinish)
    if (edited !== undefined) aim.edited = edited
  }

  /** Record a copy that arrived as `cardId`: what its exported id means, or, with none, its name. */
  const recordArrival = (change: AddChange | MoveToChange, cardId: number): void => {
    const copy: AddedCopy = { ...printingTupleOf(change), cardId, name: change.cardName }
    if (change.cardId === undefined) addedByName.set(change.cardName, copy)
    else aimAt(change.cardId, { line: copy, arrived: true })
  }

  /** Whether a copy lands on `line`. A line that comes without its count cannot be judged. */
  const joins = (line: RetargetLine): boolean =>
    params.joinsLiveLine === true && line.quantity !== undefined && !isDrained(line)

  for (const change of changes) {
    if (
      change.action === 'move-to' &&
      change.replacesCardId !== undefined &&
      params.pins !== 'append'
    ) {
      // A copy pinning a name-only line targets an existing line, so the
      // pinned id resolves like an edit's; the landing id is the pinned line
      // itself when the copy converts it in place, else a fresh one as for an add.
      const pinned = resolveExisting(change, change.cardName, change.replacesCardId)
      if (pinned === undefined) {
        conflicts.push({ change, reason: 'target-not-found' })
        continue
      }
      const inPlace = change.cardId === change.replacesCardId
      // A split pin leaves its line name-only; a pin that converts the line
      // writes its printing there.
      if (inPlace || params.pins === 'in-place') {
        landed(change, change.replacesCardId, pinned.cardId)
      } else {
        take(pinned.cardId, 1)
      }
      if (inPlace) {
        retargeted.push({ ...change, cardId: pinned.cardId, replacesCardId: pinned.cardId })
        continue
      }
      retargeted.push({ ...change, cardId: land(change), replacesCardId: pinned.cardId })
      continue
    }

    if (change.action === 'add' || change.action === 'move-to') {
      const cardId = land(change)
      if (change.action === 'add' || change.replacesCardId === undefined) {
        retargeted.push(withCardId(change, cardId))
        continue
      }
      // A pin on an `append` list is an arrival like any other, which pins no
      // entry. Only a `replacement` needs the field, which then names the copy itself.
      const { replacesCardId: _pinned, ...arrival } = change
      retargeted.push({
        ...arrival,
        cardId,
        ...(change.replacement === undefined ? {} : { replacesCardId: cardId }),
      })
      continue
    }

    if (UNTARGETED_ACTIONS.has(change.action) || !('cardName' in change)) {
      retargeted.push(change)
      continue
    }

    const exportedId = 'cardId' in change ? change.cardId : undefined
    const target = resolveExisting(change, change.cardName, exportedId)?.cardId
    if (target === undefined) {
      conflicts.push({ change, reason: 'target-not-found' })
      continue
    }
    landed(change, exportedId, target)
    if (change.action === 'remove' || change.action === 'move-from') take(target, 1)
    retargeted.push(target === exportedId ? change : withCardId(change, target))
  }

  return { retargeted, conflicts, mayFold }

  /** The id of the line an arriving copy lands on: one that is here, or a new one. */
  function land(change: AddChange | MoveToChange): number {
    const shared = flat ? undefined : arrivedUnder(change)
    if (shared !== undefined) return shared
    // A deck copy under the number of a line that is here: the number goes on
    // meaning that line. A flat copy is always a line of its own.
    const exportedId = change.cardId
    if (!flat && exportedId !== undefined && namesHeldLine(change, exportedId)) {
      const { replacesCardId: _pinned, ...copy } = { replacesCardId: undefined, ...change }
      const line = resolveExisting(copy, change.cardName, exportedId)
      // Found under another number, a line is this copy's only as a proxy is a proxy.
      const proxy = effectiveLabels(change.labels, params.listLabels).includes('proxy')
      const sameKind =
        line?.cardId === exportedId ||
        file.relabelled.has(exportedId) ||
        (line !== undefined && isProxy(line) === proxy)
      if (line !== undefined && sameKind && joins(line)) {
        take(line.cardId, -1)
        return line.cardId
      }
    }
    const cardId = startLine()
    // Only a negative number says the copy was a line of its own. Any other folds
    // onto an identical line, unless the file edits a line of the card: that edit
    // would reach both.
    const numbered = exportedId !== undefined && isProvisionalId(exportedId)
    if (!numbered && !file.edited.has(change.cardName)) mayFold.add(cardId)
    recordArrival(change, cardId)
    return cardId
  }

  /**
   * Whether a deck arrival's number can be a line of the list. One with no
   * printing says too little to look for its line under another number: the copy
   * would take on whatever printing the card's line here has.
   */
  function namesHeldLine(change: AddChange | MoveToChange, exportedId: number): boolean {
    if (isProvisionalId(exportedId)) return false
    if (hasSpecificPrinting(change) || aims.has(exportedId)) return true
    return lineById.get(exportedId)?.name === change.cardName && !made.has(exportedId)
  }

  /** The line an earlier copy of this arrival's card started under the same exported id. */
  function arrivedUnder(change: AddChange | MoveToChange): number | undefined {
    const aim = change.cardId === undefined ? undefined : aims.get(change.cardId)
    if (aim === undefined || aim === 'gone' || !aim.arrived) return undefined
    return aim.line.name === change.cardName ? aim.line.cardId : undefined
  }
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
   * The first placeholder for a line the import starts, counted down from there:
   * below the ones an editor's list already holds. -1 when omitted.
   */
  firstPlaceholder?: number
}

/** What {@link importIntoList} produced. */
export type ListImport<TData> = {
  /** The list with every applicable change replayed. */
  data: TData
  /** The changes that applied, re-aimed, each new line under its placeholder. */
  applied: ChangeEvent[]
  /** The re-target's conflicts, then the changes the reducer refused. */
  conflicts: ImportConflict[]
}

/**
 * Bring an imported change list onto a list: re-target it at the list's card
 * IDs, giving each line it creates a placeholder, then replay it with the
 * list type's reducer (`replayAssigningIds`). A new line keeps its placeholder,
 * which only the save turns into an `&N`; a deck copy that merges onto a line
 * takes that line's id. A caller that saves between batches then settles `state`
 * on the save's `assignedIds` ({@link settleRetargetState}).
 *
 * Retargeting only guarantees the target *card* resolves; a change can still
 * miss at apply time (an `unset-commander` on a card outside the commander
 * section, a commander action aimed at a flat list). Those are reported as
 * conflicts and left out of `applied`, so a save names only real edits. The
 * one protocol both the admin import route and an editor's import use.
 */
export function importIntoList<TData>(params: ListImportParams<TData>): ListImport<TData> {
  const state = params.state ?? createRetargetState()
  const { retargeted, conflicts, mayFold } = retargetImportedChanges({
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
    startsLine: (placeholder) => !mayFold.has(placeholder),
    keepPlaceholders: true,
    ...(params.firstPlaceholder === undefined ? {} : { firstPlaceholder: params.firstPlaceholder }),
    ...(params.art === undefined ? {} : { art: params.art }),
  })
  // A copy that merged onto a line of the list started none.
  for (const id of state.made) {
    if (isProvisionalId(id) && replayed.resolved.get(id) !== id) state.made.delete(id)
  }
  const live = new Set(params.ops.cardIds(replayed.data))
  for (const id of live) if (isProvisionalId(id)) state.made.add(id)
  settleRetargetState(state, (id) => {
    const now = isProvisionalId(id) ? replayed.resolved.get(id) : id
    return now !== undefined && live.has(now) ? now : undefined
  })
  const missed = new Set(replayed.unmatched.map((item) => item.change))
  return {
    data: replayed.data,
    applied: replayed.changes.filter((change) => !missed.has(change)),
    conflicts: [
      ...conflicts.map((item) => ({ ...item, change: withoutProvisionalIds(item.change) })),
      ...refusedToConflicts(replayed.unmatched),
    ],
  }
}
