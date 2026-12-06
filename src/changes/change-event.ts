import type { Finish, Condition, ConditionUpdate } from '../card/finish-condition'
import type { Board } from '../list/deck'
import type { ListType } from '../list/list-type'
import {
  carriedLabels,
  formatLabelOverride,
  normalizedOverride,
  sameLabelOverride,
  type CardLabel,
  type LabelOverride,
  type SignedCardLabel,
} from '../card/card-labels'
import { noteOrUndefined } from '../card/note-helpers'
import {
  type CardCategory,
  foldCategoryCardName,
  formatCardCategories,
  normalizeCardCategories,
  normalizeCardCategory,
  sameCardCategories,
} from '../card/card-categories'
import {
  cardTagsDelta,
  normalizeCardTag,
  normalizedTags,
  sameCardTags,
  type CardTag,
} from '../card/card-tags'
import {
  displayLanguage,
  isCardLanguage,
  LANGUAGE_PARSE_NAMES,
  type CardLanguage,
} from '../card/card-language'
import { resolvePrinting } from '../card/card-line'
import { isConditionUpdate, isFinish } from '../card/finish-condition'
import { formatTokenTail, printingLabel } from '../card/card-line-tail'

/** The persisted language names, looked up so an unknown code cannot index past the table. */
const PARSE_NAME_BY_CODE: ReadonlyMap<string, string> = new Map(
  Object.entries(LANGUAGE_PARSE_NAMES),
)

/**
 * A condition *update*: a grade to record, or `'NONE'` to clear a recorded
 * grade. `undefined` means "leave the entry's condition alone" — the engines
 * only touch condition when the field is defined — so clearing needs a value of
 * its own rather than an absence. Every apply path funnels the value through
 * {@link isCondition}, so `'NONE'` lands as an entry with no condition.
 */
export type { ConditionUpdate } from '../card/finish-condition'

// ── Discriminated union types ───────────────────────────────────────

/** Reference to a named list (deck, collection, or wanted list). */
export type ListRef = {
  type: ListType
  name: string
}

export type BaseChange = {
  id: string
  timestamp: number
  cardName: string
  cardId?: number
}

export type AddChange = BaseChange & {
  action: 'add'
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The added copy's language. Omitted means English (the bare-line default). */
  language?: CardLanguage
  /**
   * Label override the new card starts with, where the list type carries labels
   * (see {@link SetLabelChange}). Rides the add
   * event itself (rather than a follow-up set-label) so the label lands on the
   * added copy and never on a same-named existing entry. Not annotated in the
   * changelog text line.
   */
  labels?: LabelOverride
  /**
   * The tags the new card starts with. Rides the add for the same
   * reason `labels` does: the tags belong to the added copy, never to a
   * same-named existing line. Not annotated in the changelog text line.
   */
  tags?: CardTag[]
  /** Deck board the card was added to. Omitted/`Main` renders without annotation. */
  board?: Board
  /** Section the card was added to. Defaults to `DEFAULT_SECTION` ("Main") when omitted. */
  section?: string
}

export type RemoveChange = BaseChange & {
  action: 'remove'
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The removed copy's language. Omitted means English (the bare-line default). */
  language?: CardLanguage
  /**
   * The label override the removed line carried, where the list type carries
   * labels. Recorded so {@link areOppositeChanges} can treat label state as part
   * of a card's identity: re-adding a `[proxy]` copy of a card that was removed
   * as a real one is not the removal undone, and must not cancel it. Like
   * {@link AddChange.labels} it is not annotated in the changelog text line, so a
   * surface that does not know a line's labels may leave it absent.
   */
  labels?: LabelOverride
  /**
   * The `#tag` tokens the removed line carried, recorded like `labels` so
   * {@link areOppositeChanges} treats them as part of the copy's identity.
   */
  tags?: CardTag[]
  /** Deck board the card was removed from. Omitted/`Main` renders without annotation. */
  board?: Board
}

export type SetCommanderChange = BaseChange & {
  action: 'set-commander'
}

export type UnsetCommanderChange = BaseChange & {
  action: 'unset-commander'
}

export type SetFinishChange = BaseChange & {
  action: 'set-finish'
  finish: Finish
}

export type SetPrintingChange = BaseChange & {
  action: 'set-printing'
  set?: string
  collectorNumber?: string
  finish?: Finish
  /** A grade, or `'NONE'` to clear the recorded grade. */
  condition?: ConditionUpdate
  /**
   * The printing's language, when the change specifies one. An absent value
   * leaves the entry's language alone (unlike `finish`, which is rewritten
   * wholesale) — language changes have their own {@link SetLanguageChange}.
   */
  language?: CardLanguage
}

export type SetNoteChange = BaseChange & {
  action: 'set-note'
  /** The new note text. Empty string clears the note. */
  note: string
}

export type SetLanguageChange = BaseChange & {
  action: 'set-language'
  /** The new language. `en` clears the line's token (a bare line means English). */
  language: CardLanguage
}

/**
 * Applies wherever the list type carries labels — the whole vocabulary on a
 * collection, `proxy` alone on a deck, never on a wanted list (see
 * `LIST_TYPE_LABELS`). The write surfaces validate the set against the type;
 * the event itself just carries it.
 */
export type SetLabelChange = BaseChange & {
  action: 'set-label'
  /**
   * The new label override (signed: `["trade","no-sale"]`), replacing the
   * line's own. An empty array clears it (the list default applies again).
   */
  labels: LabelOverride
}

/**
 * One tag put on a card. Tags are recorded one event per tag rather than as a
 * whole-set replacement: an open, additive vocabulary diffs badly as a set, and
 * a per-tag event is what lets adding and then removing the same tag cancel
 * out in an edit session ({@link areOppositeChanges}). Applies on every list
 * type. The tag is canonical (trimmed, single-spaced) and carries no `#` sigil.
 */
export type AddTagChange = BaseChange & {
  action: 'add-tag'
  tag: CardTag
}

/** One tag taken off a card — the opposite of {@link AddTagChange}. */
export type RemoveTagChange = BaseChange & {
  action: 'remove-tag'
  tag: CardTag
}

/**
 * A `move-from`: one copy leaving this list for `to`. What rides with the copy
 * — its tags, carried labels and note — is {@link MovedCopyFields}; none of
 * it is annotated in the changelog text line (the entry's event block holds it).
 */
export type MoveFromChange = BaseChange &
  MovedCopyFields & {
    action: 'move-from'
    set?: string
    collectorNumber?: string
    finish?: Finish
    condition?: Condition
    /** The moved copy's language. Omitted means English (the bare-line default). */
    language?: CardLanguage
    /** The list this card was moved to. */
    to: ListRef
  }

/**
 * A `move-to`: one copy arriving in this list from `from`, carrying
 * {@link MovedCopyFields} — except on a pinning move (`replacesCardId`) that
 * converts a line in place: that line keeps its own labels and note. A pin
 * that splits lands the copy as a normal arrival, payload and all.
 */
export type MoveToChange = BaseChange &
  MovedCopyFields & {
    action: 'move-to'
    set?: string
    collectorNumber?: string
    finish?: Finish
    condition?: Condition
    /** The moved copy's language. Omitted means English (the bare-line default). */
    language?: CardLanguage
    /** The list this card was moved from. */
    from: ListRef
    /**
     * Destination section (decks; flat lists place the copy in that section).
     * Like `AddChange.section`: applied by the reducer when the copy lands,
     * never rendered in a changelog line.
     */
    section?: string
    /**
     * The SOURCE list's line id the copy was taken from. A removal hint for the
     * incoming-move writer (`applyCrossListMoves`); a name + printing match is
     * the fallback. `cardId` on an in-stack move-to is the destination's own line id.
     */
    sourceCardId?: number
    /**
     * The destination's own name-only line this copy PINS instead of adding a
     * copy to the list (the swap wizard setting a printing from a copy owned
     * elsewhere). Equal to `cardId`: the line is converted in place — it takes
     * the event's printing and keeps its `&N` and quantity (every copy of a deck
     * line's fill repeats the event, the later ones changing nothing). On a deck
     * that is legal only when the copy's landed labels equal the line's
     * effective ones (`pinConvertsInPlace`: `proxy` is a physical fact, so a pin
     * never turns a proxy real or the reverse); an in-place event that fails it
     * is refused. Different from `cardId`: one copy is taken off that line (the
     * line goes when empty) and lands on `cardId` as a normal arrival — its own
     * labels, tags and note — a deck line filled partially, from several
     * printings, or by a copy whose labels differ. Never rendered in a changelog
     * line.
     */
    replacesCardId?: number
    /**
     * A printing added to the SOURCE list in place of the copy taken — the swap
     * wizard's "replace taken copies" option. Applied by the incoming-move
     * writer (a plain `add` on the source, logged there); the destination's own
     * reducer ignores it.
     */
    replacement?: MoveReplacement
  }

/** The printing a source list receives back for a copy a `move-to` took (see {@link MoveToChange.replacement}). */
export type MoveReplacement = {
  set: string
  collectorNumber: string
  finish?: Finish
  /** Omitted means English (the bare-line default). */
  language?: CardLanguage
}

/**
 * Base for section-structural changes. These target a section rather than a specific card,
 * so they intentionally carry no `cardName`/`cardId`.
 */
export type SectionMetaBase = {
  id: string
  timestamp: number
}

export type AddSectionChange = SectionMetaBase & {
  action: 'add-section'
  section: string
}

export type RemoveSectionChange = SectionMetaBase & {
  action: 'remove-section'
  section: string
}

export type RenameSectionChange = SectionMetaBase & {
  action: 'rename-section'
  /** The existing section name being renamed. */
  section: string
  /** The new name for the section. */
  newSection: string
}

/** Moves an existing card into a section. Keyed by card like the other per-card changes. */
export type SetSectionChange = BaseChange & {
  action: 'set-section'
  section: string
}

/**
 * A card's categories in one list, set wholesale. Keyed by card NAME — a
 * category applies to every line of that name, whatever its printing, section
 * or quantity — so it deliberately carries no `cardId`, and it never follows a
 * move. An empty `categories` clears the card's categories.
 *
 * Unlike tags, this is a whole-list replacement rather than a per-value delta:
 * order is meaning (the first entry is the primary category), so a categories
 * gesture is one latest-wins event.
 */
export type SetCategoriesChange = SectionMetaBase & {
  action: 'set-categories'
  cardName: string
  /** The card's categories, primary first. Empty clears them. */
  categories: CardCategory[]
}

/** Renames one category throughout a list's vocabulary and every card that uses it. */
export type RenameCategoryChange = SectionMetaBase & {
  action: 'rename-category'
  /** The existing category name being renamed. */
  category: string
  /** The new name for the category. */
  newCategory: string
}

/** Sets the list's category display order; the first of a card's list is its primary. */
export type SetCategoryOrderChange = SectionMetaBase & {
  action: 'set-category-order'
  /** The vocabulary in its new display order. Empty falls back to the configured default. */
  order: CardCategory[]
}

export type ChangeEvent =
  | AddChange
  | RemoveChange
  | SetCommanderChange
  | UnsetCommanderChange
  | SetFinishChange
  | SetPrintingChange
  | SetLanguageChange
  | SetNoteChange
  | SetLabelChange
  | AddTagChange
  | RemoveTagChange
  | MoveFromChange
  | MoveToChange
  | AddSectionChange
  | RemoveSectionChange
  | RenameSectionChange
  | SetSectionChange
  | SetCategoriesChange
  | RenameCategoryChange
  | SetCategoryOrderChange

/** Derived from the union — kept as a convenience alias for switch statements. */
export type ChangeAction = ChangeEvent['action']

/**
 * Every valid {@link ChangeAction}, as a runtime array for validation (e.g. when
 * parsing an imported change file). The `satisfies` check makes the compiler flag
 * this list if a new action variant is added to {@link ChangeEvent} but not here.
 */
export const CHANGE_ACTIONS = [
  'add',
  'remove',
  'set-commander',
  'unset-commander',
  'set-finish',
  'set-printing',
  'set-language',
  'set-note',
  'set-label',
  'add-tag',
  'remove-tag',
  'set-categories',
  'move-from',
  'move-to',
  'add-section',
  'remove-section',
  'rename-section',
  'set-section',
  'rename-category',
  'set-category-order',
] as const satisfies readonly ChangeAction[]

/**
 * The actions the categories sidecar answers to — the one enumeration of "this
 * is a category change". Stated once because the two places that need it are
 * runtime membership tests the compiler cannot keep exhaustive: the sidecar's
 * commit filter and the import retargeter's untargeted set.
 */
export const CATEGORY_ACTIONS = [
  'set-categories',
  'rename-category',
  'set-category-order',
] as const satisfies readonly ChangeAction[]

/**
 * The three category events as one union — "a change the categories sidecar
 * answers to", stated in the type system rather than only as the runtime
 * {@link CATEGORY_ACTIONS} membership test.
 *
 * Every seam that carries category events and nothing else (a CLI session's
 * staged edits, the `ritual categories` write tail, an undo entry's restore)
 * takes this rather than the whole {@link ChangeEvent} union, so staging a
 * non-category event there is a compile error instead of an event the sidecar
 * commit silently filters out.
 */
export type CategoryChange = Extract<ChangeEvent, { action: (typeof CATEGORY_ACTIONS)[number] }>

/**
 * The card-LINE subset of {@link ChangeEvent} — every variant that targets one
 * card line, so both `.cardName` and the optional `.cardId` are always readable.
 * Producers that never emit list-level changes (the file diff, the deck-sync
 * differ) return this.
 *
 * Excludes the section-structural three (they target a section) and
 * `set-categories`: that one names a card but is keyed by *name*, carries no
 * `cardId` at all, and is written to the categories sidecar rather than to a
 * line — so a producer of card-line changes can never emit one.
 */
export type CardChange = Exclude<Extract<ChangeEvent, { cardName: string }>, SetCategoriesChange>

/** Distributes Omit over each member of a union, preserving discriminated-union structure. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** The subset of ChangeEvent fields that applyChange* functions need (no id/timestamp). */
export type ChangeInput = DistributiveOmit<ChangeEvent, 'id' | 'timestamp'>

/** Printing metadata shared by Card operations and API boundaries */
export type CardPrintingOptions = {
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  language?: CardLanguage
  cardId?: number
}

/** A {@link PrintingTuple} plus the optional card id: the input {@link printingOptionsFrom} projects. */
export type PrintingTupleWithId = PrintingTuple & { cardId?: number }

/**
 * Project a card entry's printing identity into {@link CardPrintingOptions} —
 * the required projection wherever an entry (or {@link PrintingTuple}) becomes
 * change-event options. Written as an explicit destructuring so a future
 * printing dimension (a new tuple field) is a compile-time change at this one
 * site rather than a silent drop at every open-coded call site.
 */
export function printingOptionsFrom(entry: PrintingTupleWithId): CardPrintingOptions {
  const { set, collectorNumber, finish, condition, language, cardId } = entry
  return { set, collectorNumber, finish, condition, language, cardId }
}

/** A line's printing fields (set, collector number, finish, condition, language) and nothing else. */
export function printingTupleOf(line: PrintingTuple): PrintingTuple
/** As above, for a line that may be missing: undefined for no line. */
export function printingTupleOf(line: PrintingTuple | undefined): PrintingTuple | undefined
export function printingTupleOf(line: PrintingTuple | undefined): PrintingTuple | undefined {
  if (line === undefined) return undefined
  const { set, collectorNumber, finish, condition, language } = line
  return { set, collectorNumber, finish, condition, language }
}

/**
 * What rides with a copy across a cross-list move, beside its printing: the
 * one statement of the move payload, shared by the move events, a change
 * bundle's moves, and every engine shape a moving copy passes through.
 *
 * - `tags` — the copy's `#tag` tokens. Every list type carries tags, so they
 *   land on the destination line unfiltered.
 * - `labels` — on a move event (and a bundle move), the copy's labels **as its
 *   source states them** (`carriedLabels`), signed: the positives are its
 *   effective labels there (the line's override applied to the source list's
 *   default); a `no-` names a label the source had an opinion on — its default
 *   holds it, or the line names it — that the copy lacks. A label the source
 *   never mentioned is absent. On arrival the destination keeps each stated
 *   label's state, takes its own default for the rest (and for `proxy` keeps
 *   the source's fact whenever the source type carries it), filters by what its
 *   type accepts, and writes the minimal override (`arrivalLabels`). A payload
 *   of positives alone — an older event — reads as an opinion on exactly those
 *   labels. They are frozen at the move gesture: an editor session that later
 *   edits the source list's default does not change what an earlier move
 *   recorded. On an engine shape that describes a *line* (`PhysicalCard`,
 *   `RemovedCopy`), it is that line's own override; the shape says so.
 * - `note` — the copy's note, landing on the destination line on every list
 *   type, except that a deck quantity-merge onto a line with a different note
 *   keeps that line's note and reports this one as dropped.
 */
export type MovedCopyFields = {
  tags?: CardTag[]
  labels?: LabelOverride
  note?: string
}

/**
 * {@link MovedCopyFields} with every key present (each may be `undefined`):
 * what {@link movedCopyOf} returns, and what a hand-off that must state every
 * field takes — a caller that forgot one would otherwise compile as "none".
 */
export type MovedCopyPayload = {
  [K in keyof Required<MovedCopyFields>]: MovedCopyFields[K] | undefined
}

/** The shape {@link movedCopyOf} reads: anything carrying the move payload, possibly readonly. */
export type MovedCopySource = {
  tags?: readonly CardTag[]
  labels?: readonly SignedCardLabel[]
  note?: string
}

/**
 * Project a copy's move payload into its stored form: tags and labels
 * canonical (sorted, deduplicated) and an empty set, like an empty note,
 * absent — so two moves of the same copy always serialize to the same bytes.
 * Every move event, bundle move and engine hand-off builds its payload here.
 */
export function movedCopyOf(source: MovedCopySource): MovedCopyPayload {
  return {
    tags: normalizedTags(source.tags),
    labels: normalizedOverride(source.labels),
    note: noteOrUndefined(source.note),
  }
}

/**
 * The move payload a copy leaving `line` carries: the line's tags and note, and
 * its labels as its list (default `listDefault`) states them (`carriedLabels`)
 * — never the raw override, which would lose inherited labels and the source's
 * negations. Every move emitter builds its payload here.
 */
export function movedCopyFromLine(
  line: MovedCopySource | undefined,
  listDefault: readonly CardLabel[] | undefined,
): MovedCopyPayload {
  return movedCopyOf({
    tags: line?.tags,
    labels: carriedLabels(line?.labels, listDefault),
    note: line?.note,
  })
}

/**
 * {@link printingOptionsFrom} with the language *resolved*: a bare line's
 * absent language reads as `en` rather than staying undefined. This is the
 * projection an edit's "before" tuple needs — on a set-printing event an absent
 * language means "leave the token alone", which would let an undo keep a
 * language the forward edit had changed.
 */
export function resolvedPrintingOptionsFrom(entry: PrintingTupleWithId): CardPrintingOptions {
  return { ...printingOptionsFrom(entry), language: displayLanguage(entry.language) }
}

/** Create a unique ID for a change event */
export function createChangeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/** Options for add/remove actions. */
export type AddRemoveOptions = {
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The copy's language. Omitted means English (the bare-line default). */
  language?: CardLanguage
  /**
   * The copy's label override, where the type carries labels: what an `add`
   * starts the new card with, and what the line a `remove` takes away was
   * carrying (see {@link RemoveChange.labels}).
   */
  labels?: LabelOverride
  /** The copy's `#tag` tokens — what an `add` starts with, what a `remove` took away. */
  tags?: CardTag[]
  cardId?: number
  /** Deck board the card was added to / removed from (e.g. `Sideboard`, `Maybeboard`). */
  board?: Board
  /** Section the card was added to (flat lists and decks). Only consumed by `add`. */
  section?: string
}

/** Options for set-commander / unset-commander actions. */
export type CommanderOptions = {
  cardId?: number
}

/** Options for set-finish action. */
export type SetFinishOptions = {
  finish: Finish
  cardId?: number
}

/** Options for set-printing action. An undefined set/collectorNumber means "no specific printing". */
export type SetPrintingOptions = {
  set?: string
  collectorNumber?: string
  finish?: Finish
  /** A grade, or `'NONE'` to clear the recorded grade. */
  condition?: ConditionUpdate
  /** The printing's language, when the change specifies one (see {@link SetPrintingChange}). */
  language?: CardLanguage
  cardId?: number
}

/** The set/collector-number/finish/condition/language tuple that identifies a printing. */
export type PrintingTuple = {
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** Omitted means English (the bare-line default). */
  language?: CardLanguage
}

/**
 * Whether two printings are equivalent, normalizing absent values to their
 * defaults (no set/CN, `nonfoil` finish, `NM` condition, `en` language). Set
 * codes and collector numbers compare case-insensitively — a printing is
 * identified case-insensitively project-wide (`printingKey`), and `507A` and
 * `507a` are the same printing.
 */
export function isSamePrinting(a: PrintingTuple, b: PrintingTuple): boolean {
  return (
    (a.set?.toLowerCase() ?? '') === (b.set?.toLowerCase() ?? '') &&
    (a.collectorNumber?.toLowerCase() ?? '') === (b.collectorNumber?.toLowerCase() ?? '') &&
    (a.finish ?? 'nonfoil') === (b.finish ?? 'nonfoil') &&
    (a.condition ?? 'NM') === (b.condition ?? 'NM') &&
    displayLanguage(a.language) === displayLanguage(b.language)
  )
}

/** Options for set-language action. */
export type SetLanguageOptions = {
  language: CardLanguage
  cardId?: number
}

/** Options for set-note action. */
export type SetNoteOptions = {
  note: string
  cardId?: number
}

/** Options for set-label action. */
export type SetLabelOptions = {
  /** The new label override; an empty array clears it. */
  labels: LabelOverride
  cardId?: number
}

/** Options for move-from action: the printing, the {@link MovedCopyFields} payload, the destination. */
export type MoveFromOptions = MovedCopySource & {
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The moved copy's language. Omitted means English (the bare-line default). */
  language?: CardLanguage
  cardId?: number
  to: ListRef
}

/** Options for move-to action: the printing, the {@link MovedCopyFields} payload, the source. */
export type MoveToOptions = MovedCopySource & {
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** The moved copy's language. Omitted means English (the bare-line default). */
  language?: CardLanguage
  cardId?: number
  from: ListRef
  /** Destination section (decks; flat lists place the copy in that section); see {@link MoveToChange.section}. */
  section?: string
  /** Source line id hint; see {@link MoveToChange.sourceCardId}. */
  sourceCardId?: number
  /** The destination line this copy pins; see {@link MoveToChange.replacesCardId}. */
  replacesCardId?: number
  /** The printing the source receives back; see {@link MoveToChange.replacement}. */
  replacement?: MoveReplacement
}

function makeBase(cardName: string, cardId?: number): BaseChange {
  return { id: createChangeId(), timestamp: Date.now(), cardName, cardId }
}

export function createAddChange(cardName: string, options?: AddRemoveOptions): AddChange {
  return {
    ...makeBase(cardName, options?.cardId),
    action: 'add',
    set: options?.set,
    collectorNumber: options?.collectorNumber,
    finish: options?.finish,
    condition: options?.condition,
    language: options?.language,
    labels: normalizedOverride(options?.labels),
    tags: normalizedTags(options?.tags),
    board: options?.board,
    section: options?.section,
  }
}

export function createRemoveChange(cardName: string, options?: AddRemoveOptions): RemoveChange {
  return {
    ...makeBase(cardName, options?.cardId),
    action: 'remove',
    set: options?.set,
    collectorNumber: options?.collectorNumber,
    finish: options?.finish,
    condition: options?.condition,
    language: options?.language,
    labels: normalizedOverride(options?.labels),
    tags: normalizedTags(options?.tags),
    board: options?.board,
  }
}

export function createSetCommanderChange(
  cardName: string,
  options?: CommanderOptions,
): SetCommanderChange {
  return { ...makeBase(cardName, options?.cardId), action: 'set-commander' }
}

export function createUnsetCommanderChange(
  cardName: string,
  options?: CommanderOptions,
): UnsetCommanderChange {
  return { ...makeBase(cardName, options?.cardId), action: 'unset-commander' }
}

export function createSetFinishChange(
  cardName: string,
  options: SetFinishOptions,
): SetFinishChange {
  return { ...makeBase(cardName, options.cardId), action: 'set-finish', finish: options.finish }
}

export function createSetPrintingChange(
  cardName: string,
  options: SetPrintingOptions,
): SetPrintingChange {
  return {
    ...makeBase(cardName, options.cardId),
    action: 'set-printing',
    set: options.set,
    collectorNumber: options.collectorNumber,
    finish: options.finish,
    condition: options.condition,
    language: options.language,
  }
}

export function createSetLanguageChange(
  cardName: string,
  options: SetLanguageOptions,
): SetLanguageChange {
  return {
    ...makeBase(cardName, options.cardId),
    action: 'set-language',
    language: options.language,
  }
}

export function createSetNoteChange(cardName: string, options: SetNoteOptions): SetNoteChange {
  return { ...makeBase(cardName, options.cardId), action: 'set-note', note: options.note }
}

export function createSetLabelChange(cardName: string, options: SetLabelOptions): SetLabelChange {
  // Canonical like every other creator; an empty override stays `[]` — on a
  // set-label that is the clear, not an absent field.
  return {
    ...makeBase(cardName, options.cardId),
    action: 'set-label',
    labels: normalizedOverride(options.labels) ?? [],
  }
}

/** Options for the add-tag / remove-tag actions. */
export type TagOptions = {
  cardId?: number
  /** The tag as typed; stored canonical (trimmed, single-spaced) and without its `#`. */
  tag: CardTag
}

export function createAddTagChange(cardName: string, options: TagOptions): AddTagChange {
  return {
    ...makeBase(cardName, options.cardId),
    action: 'add-tag',
    tag: normalizeCardTag(options.tag),
  }
}

export function createRemoveTagChange(cardName: string, options: TagOptions): RemoveTagChange {
  return {
    ...makeBase(cardName, options.cardId),
    action: 'remove-tag',
    tag: normalizeCardTag(options.tag),
  }
}

export function createMoveFromChange(cardName: string, options: MoveFromOptions): MoveFromChange {
  return {
    ...makeBase(cardName, options.cardId),
    action: 'move-from',
    set: options.set,
    collectorNumber: options.collectorNumber,
    finish: options.finish,
    condition: options.condition,
    language: options.language,
    ...movedCopyOf(options),
    to: options.to,
  }
}

export function createMoveToChange(cardName: string, options: MoveToOptions): MoveToChange {
  return {
    ...makeBase(cardName, options.cardId),
    action: 'move-to',
    set: options.set,
    collectorNumber: options.collectorNumber,
    finish: options.finish,
    condition: options.condition,
    language: options.language,
    ...movedCopyOf(options),
    from: options.from,
    section: options.section,
    sourceCardId: options.sourceCardId,
    replacesCardId: options.replacesCardId,
    replacement: options.replacement,
  }
}

/**
 * The destination-side `move-to` a saved `move-from` implies. The one place
 * that decides what rides across a cross-list move — every commit path (the
 * editor saves' disk path, the unified editor's open-session path) must derive
 * the mirror event here, so the two halves can never drift apart. The ids
 * follow {@link MoveToChange}'s contract: the source line's id becomes
 * `sourceCardId`, and `cardId` is the DESTINATION line's own `&N` — passed as
 * `destCardId` once the destination has allocated (or merged onto) its line,
 * absent when the caller does not know it yet.
 */
export function mirrorMoveTo(
  move: MoveFromChange,
  from: ListRef,
  destCardId?: number,
): MoveToChange {
  const { cardId: sourceCardId, ...printing } = printingOptionsFrom(move)
  return createMoveToChange(move.cardName, {
    ...printing,
    ...movedCopyOf(move),
    cardId: destCardId,
    from,
    sourceCardId,
  })
}

/**
 * A source line as a move reads it: its own name spelling, its printing as
 * written, its `&N`, and the payload riding with it — with `labels` already
 * the copy's *carried* labels (`carriedLabels`: its labels as its source states them).
 */
export type DepartingLine = PrintingTupleWithId & MovedCopyFields & { name: string }

/**
 * The source-side `move-from` a departing line is logged as: the LINE that
 * left, by its own name spelling, its printing as written (a bare finish stays
 * bare) and its `&N` — the counterpart of {@link mirrorMoveTo}, used by every
 * engine that takes a copy out of a list it is not saving (`ritual move`, an
 * editor save's incoming moves).
 */
export function mirrorMoveFrom(line: DepartingLine, to: ListRef): MoveFromChange {
  return createMoveFromChange(line.name, { ...printingOptionsFrom(line), ...movedCopyOf(line), to })
}

/**
 * Fail an exhaustive `switch` over {@link ChangeAction} that met a value the
 * compiler ruled out — a bug, never input: every event crossing a boundary has
 * passed `decodeChangeEvent`, which refuses an unknown action. The message is a
 * code identifier, not prose, so this fenced module stays clear of `src/i18n`.
 */
export function unhandledChangeAction(_change: never): never {
  throw new Error('unhandled_change_action')
}

/** Whether two list refs name the same list (same type and name). */
export function sameListRef(a: ListRef, b: ListRef): boolean {
  return a.type === b.type && a.name === b.name
}

function makeSectionMetaBase(): SectionMetaBase {
  return { id: createChangeId(), timestamp: Date.now() }
}

export function createAddSectionChange(section: string): AddSectionChange {
  return { ...makeSectionMetaBase(), action: 'add-section', section }
}

export function createRemoveSectionChange(section: string): RemoveSectionChange {
  return { ...makeSectionMetaBase(), action: 'remove-section', section }
}

export function createRenameSectionChange(
  section: string,
  newSection: string,
): RenameSectionChange {
  return { ...makeSectionMetaBase(), action: 'rename-section', section, newSection }
}

export function createSetSectionChange(
  cardName: string,
  section: string,
  cardId?: number,
): SetSectionChange {
  return { ...makeBase(cardName, cardId), action: 'set-section', section }
}

/**
 * Set a card's categories wholesale. Name-keyed by construction: the event
 * carries no `cardId`, because the assignment covers every line of that name.
 */
export function createSetCategoriesChange(
  cardName: string,
  categories: readonly CardCategory[],
): SetCategoriesChange {
  return {
    ...makeSectionMetaBase(),
    action: 'set-categories',
    cardName,
    categories: normalizeCardCategories(categories),
  }
}

export function createRenameCategoryChange(
  category: string,
  newCategory: string,
): RenameCategoryChange {
  return {
    ...makeSectionMetaBase(),
    action: 'rename-category',
    category: normalizeCardCategory(category),
    newCategory: normalizeCardCategory(newCategory),
  }
}

export function createSetCategoryOrderChange(
  order: readonly CardCategory[],
): SetCategoryOrderChange {
  return {
    ...makeSectionMetaBase(),
    action: 'set-category-order',
    order: normalizeCardCategories(order),
  }
}

/** Check if two change events are exact opposites that should cancel out */
export function areOppositeChanges(a: ChangeEvent, b: ChangeEvent): boolean {
  // add-section and remove-section cancel each other for the same section name
  if (
    (a.action === 'add-section' && b.action === 'remove-section') ||
    (a.action === 'remove-section' && b.action === 'add-section')
  ) {
    return a.section === b.section
  }

  // set-commander and unset-commander cancel each other for the same card
  if (
    (a.action === 'set-commander' && b.action === 'unset-commander') ||
    (a.action === 'unset-commander' && b.action === 'set-commander')
  ) {
    if (a.cardId !== undefined && b.cardId !== undefined && a.cardId !== b.cardId) return false
    return a.cardName === b.cardName
  }

  // add-tag and remove-tag cancel each other for the same tag on the same card:
  // tagging a card and then untagging it in one session leaves nothing to log.
  if (
    (a.action === 'add-tag' && b.action === 'remove-tag') ||
    (a.action === 'remove-tag' && b.action === 'add-tag')
  ) {
    if (a.cardId !== undefined && b.cardId !== undefined && a.cardId !== b.cardId) return false
    return a.cardName === b.cardName && a.tag === b.tag
  }

  // Add/remove of the same card cancels out
  if (!(
    (a.action === 'add' && b.action === 'remove') ||
    (a.action === 'remove' && b.action === 'add')
  )) {
    return false
  }

  // Narrow to add/remove variants for field access
  const ac = a
  const bc = b

  // Card name must match
  if (ac.cardName !== bc.cardName) return false

  // Card ID must match when both are present
  if (ac.cardId !== undefined && bc.cardId !== undefined && ac.cardId !== bc.cardId) return false

  // Printing must match (both undefined or both same, case-insensitive)
  if (ac.set?.toLowerCase() !== bc.set?.toLowerCase() || ac.collectorNumber !== bc.collectorNumber)
    return false

  // Finish must match
  if (ac.finish !== bc.finish) return false

  // Condition must match
  if (ac.condition !== bc.condition) return false

  // Language must match — an absent language means English, so a bare add and
  // an explicit [en] remove of the same card are still opposites.
  if (displayLanguage(ac.language) !== displayLanguage(bc.language)) return false

  // Board must match — an absent board means the default Main board, so a
  // Sideboard add and a Main remove of the same card are not opposites.
  if ((ac.board ?? 'Main') !== (bc.board ?? 'Main')) return false

  // Labels are part of the card's identity, not a decoration on it: cancelling a
  // removal against a re-add that lands the card under a different override
  // would silently keep the *old* line, override and all, and the re-add's
  // `[proxy]` (or its absence) would never reach the file. An absent override
  // and an empty one are the same thing, so a surface that carries no labels at
  // all still cancels exactly as it did before.
  if (!sameLabelOverride(ac.labels, bc.labels)) return false

  // Tags are identity for the same reason: cancelling a removal against a
  // re-add carrying different tags would keep the old line, old tags and all.
  if (!sameCardTags(ac.tags, bc.tags)) return false

  return true
}

/** Result of a "latest wins" consolidation (set-finish / set-printing / set-note). */
export type ConsolidateResult = {
  changes: ChangeEvent[]
  addedChange: ChangeEvent | null
  cancelledChange: ChangeEvent | null
}

/** What one "latest wins" consolidation needs: which action to displace, whether the value actually changed, and how to build the new event. */
type LatestWinsSpec = {
  action: ChangeAction
  /** False when the new value equals the original — the pending change (if any) is dropped and nothing is added. */
  changed: boolean
  create: () => ChangeEvent
}

/**
 * The shared body of every `consolidateSet*` helper: remove any pending change
 * of `spec.action` for the same card (matching by cardId when both sides carry
 * one), then add the new event only when the value genuinely differs from the
 * original. The three-clause id matcher lives exactly once here.
 */
function consolidateLatestWins(
  changes: readonly ChangeEvent[],
  cardName: string,
  cardId: number | undefined,
  spec: LatestWinsSpec,
): ConsolidateResult {
  const existingIdx = changes.findIndex(
    (c) =>
      c.action === spec.action &&
      'cardName' in c &&
      c.cardName === cardName &&
      // `set-categories` is name-keyed and carries no `cardId`, so read it
      // defensively rather than assuming every card-bearing event has one.
      (cardId === undefined || !('cardId' in c) || c.cardId === undefined || c.cardId === cardId),
  )
  const cancelledChange: ChangeEvent | null =
    existingIdx !== -1 ? (changes[existingIdx] ?? null) : null
  let updatedChanges: ChangeEvent[] | null =
    existingIdx !== -1 ? changes.filter((_, i) => i !== existingIdx) : null

  let addedChange: ChangeEvent | null = null
  if (spec.changed) {
    addedChange = spec.create()
    updatedChanges = [...(updatedChanges ?? changes), addedChange]
  }

  return { changes: updatedChanges ?? untouchedChanges(changes), addedChange, cancelledChange }
}

/**
 * The list a consolidation that changed nothing hands back: the caller's own,
 * by identity. Nothing here writes to it, so a caller that passed a readonly
 * list receives that same list under the result's type.
 */
function untouchedChanges(changes: readonly ChangeEvent[]): ChangeEvent[] {
  return changes as ChangeEvent[]
}

/**
 * Apply a set-finish action with "latest wins" semantics:
 * - Removes any existing set-finish for the same card from the changelog
 * - Does not add a new change if `finish` equals `originalFinish` (card restored to original state)
 * - Otherwise adds the new set-finish change
 *
 * Returns the updated changes array plus addedChange/cancelledChange for undo tracking.
 * Returns null addedChange and null cancelledChange when the action is a no-op.
 */
export function consolidateSetFinish(
  changes: readonly ChangeEvent[],
  cardName: string,
  finish: Finish,
  originalFinish: Finish,
  cardId?: number,
): ConsolidateResult {
  return consolidateLatestWins(changes, cardName, cardId, {
    action: 'set-finish',
    changed: finish !== originalFinish,
    create: () => createSetFinishChange(cardName, { finish, cardId }),
  })
}

/**
 * Apply a set-printing action with "latest wins" semantics, mirroring
 * {@link consolidateSetFinish}:
 * - Removes any existing set-printing for the same card from the changelog
 * - Does not add a new change if `target` equals `original` (printing restored)
 * - Otherwise adds the new set-printing change
 *
 * Returns the updated changes array plus addedChange/cancelledChange for undo
 * tracking. Returns null addedChange and null cancelledChange when the action is
 * a no-op.
 */
export function consolidateSetPrinting(
  changes: readonly ChangeEvent[],
  cardName: string,
  target: PrintingTuple,
  original: PrintingTuple,
  cardId?: number,
): ConsolidateResult {
  return consolidateLatestWins(changes, cardName, cardId, {
    action: 'set-printing',
    changed: !isSamePrinting(target, original),
    create: () => createSetPrintingChange(cardName, { ...target, cardId }),
  })
}

/**
 * Apply a set-language action with "latest wins" semantics, mirroring
 * {@link consolidateSetFinish}:
 * - Removes any existing set-language for the same card from the changelog
 * - Does not add a new change if `language` equals `originalLanguage` (card
 *   restored to its original language; both sides fold missing to `en`)
 * - Otherwise adds the new set-language change
 *
 * Returns the updated changes array plus addedChange/cancelledChange for undo
 * tracking. Returns null addedChange and null cancelledChange when the action
 * is a no-op.
 */
export function consolidateSetLanguage(
  changes: readonly ChangeEvent[],
  cardName: string,
  language: CardLanguage,
  originalLanguage: CardLanguage | undefined,
  cardId?: number,
): ConsolidateResult {
  return consolidateLatestWins(changes, cardName, cardId, {
    action: 'set-language',
    changed: displayLanguage(language) !== displayLanguage(originalLanguage),
    create: () => createSetLanguageChange(cardName, { language, cardId }),
  })
}

/**
 * Apply a set-note action with "latest wins" semantics:
 * - Removes any existing set-note for the same card from the changelog
 * - Does not add a new change if `note` equals `originalNote` (note restored to original)
 * - Otherwise adds the new set-note change (an empty `note` clears the field)
 *
 * Returns the updated changes array plus addedChange/cancelledChange for undo tracking.
 * Returns null addedChange and null cancelledChange when the action is a no-op.
 */
export function consolidateSetNote(
  changes: readonly ChangeEvent[],
  cardName: string,
  note: string,
  originalNote: string,
  cardId?: number,
): ConsolidateResult {
  return consolidateLatestWins(changes, cardName, cardId, {
    action: 'set-note',
    changed: note !== originalNote,
    create: () => createSetNoteChange(cardName, { note, cardId }),
  })
}

/**
 * Apply a set-label action with "latest wins" semantics, mirroring
 * {@link consolidateSetNote}:
 * - Removes any existing set-label for the same card from the changelog
 * - Does not add a new change if `labels` equals `originalLabels` (override restored)
 * - Otherwise adds the new set-label change (an empty `labels` clears the override)
 *
 * Overrides compare by their canonical serialized form, so `['trade','sale']`
 * and `['sale','trade']` are the same override.
 */
export function consolidateSetLabel(
  changes: readonly ChangeEvent[],
  cardName: string,
  labels: LabelOverride,
  originalLabels: readonly SignedCardLabel[] | undefined,
  cardId?: number,
): ConsolidateResult {
  return consolidateLatestWins(changes, cardName, cardId, {
    action: 'set-label',
    changed: !sameLabelOverride(labels, originalLabels),
    create: () => createSetLabelChange(cardName, { labels, cardId }),
  })
}

/**
 * Apply a set-categories action with "latest wins" semantics, mirroring
 * {@link consolidateSetLabel}. Categories are a whole-list replacement in which
 * order is meaning (the first is the primary), so an edit session records one
 * event per card rather than a per-category delta, and restoring the original
 * order cancels the pending event.
 *
 * Name-keyed, so `cardId` is deliberately `undefined`: the assignment covers
 * every line of that name.
 */
/**
 * Is this change a `set-categories` for the card name whose fold key is
 * `foldedCardName` (from `foldCategoryCardName`)? The one spelling of the rule
 * both name-keyed folds need — `foldOutCardChanges` in the CLI session and
 * `foldGoneCardCategories` in the web editors — because an id-keyed fold can
 * never reach a `set-categories`, which carries no `cardId`.
 */
export function isSetCategoriesFor(change: ChangeEvent, foldedCardName: string): boolean {
  return (
    change.action === 'set-categories' && foldCategoryCardName(change.cardName) === foldedCardName
  )
}

export function consolidateSetCategories(
  changes: readonly ChangeEvent[],
  cardName: string,
  categories: readonly CardCategory[],
  originalCategories: readonly CardCategory[] | undefined,
): ConsolidateResult {
  return consolidateLatestWins(changes, cardName, undefined, {
    action: 'set-categories',
    changed: !sameCardCategories(categories, originalCategories),
    create: () => createSetCategoriesChange(cardName, categories),
  })
}

/**
 * The result of consolidating a *set* of events at once — the many-event
 * counterpart of {@link ConsolidateResult}, for edits that record one event per
 * tag.
 */
export type ConsolidateManyResult<T extends ChangeEvent = ChangeEvent> = {
  changes: ChangeEvent[]
  /** The events this edit appended, in order. */
  addedChanges: T[]
  /** The pending events this edit annihilated (each the opposite of one it would have added). */
  cancelledChanges: T[]
}

/** The two per-tag events, as one union. */
export type CardTagChange = Extract<ChangeEvent, { action: 'add-tag' | 'remove-tag' }>

/**
 * The per-tag events that turn a card's tags from `current` into `next`: one
 * `add-tag` per tag gained (in canonical order), then one `remove-tag` per tag
 * lost. **The** statement of the feature's central rule — a tag-set gesture is
 * a per-tag delta — shared by {@link consolidateTagEdits} and by every editor
 * that applies the same delta to its model, so the model and the changelog
 * cannot disagree about which tags changed. Swapping the arguments yields the
 * exact inverse, which is how the editors build their undo.
 */
export function tagEditChanges(
  cardName: string,
  next: readonly CardTag[] | undefined,
  current: readonly CardTag[] | undefined,
  cardId?: number,
): CardTagChange[] {
  const delta = cardTagsDelta(current, next)
  return [
    ...delta.added.map((tag) => createAddTagChange(cardName, { tag, cardId })),
    ...delta.removed.map((tag) => createRemoveTagChange(cardName, { tag, cardId })),
  ]
}

/**
 * Record a tag-set edit as per-tag events, cancelling against pending opposites.
 *
 * `current` is what the card's tags are *now* — its session-start tags with
 * every pending tag event already applied — and `next` is what the user asked
 * for; only the difference ({@link tagEditChanges}) is recorded. Each tag added
 * becomes an `add-tag` unless a pending `remove-tag` of that tag is waiting, in
 * which case the two cancel and nothing is logged (and vice versa for a removal
 * against a pending `add-tag`). Restoring a card's tags to their session-start
 * state therefore leaves no trace in the changelog, exactly as the "latest wins"
 * consolidations do for single-valued fields — the same opposite-pair rule
 * {@link areOppositeChanges} states, applied here so every editor shares one
 * implementation.
 */
export function consolidateTagEdits(
  changes: readonly ChangeEvent[],
  cardName: string,
  next: readonly CardTag[],
  current: readonly CardTag[] | undefined,
  cardId?: number,
): ConsolidateManyResult<CardTagChange> {
  let updated: ChangeEvent[] | null = null
  const addedChanges: CardTagChange[] = []
  const cancelledChanges: CardTagChange[] = []
  for (const event of tagEditChanges(cardName, next, current, cardId)) {
    const pending: readonly ChangeEvent[] = updated ?? changes
    const oppositeIndex = pending.findIndex((existing) => areOppositeChanges(existing, event))
    if (oppositeIndex === -1) {
      updated = [...pending, event]
      addedChanges.push(event)
    } else {
      // Only a tag event is ever the opposite of a tag event (see
      // `areOppositeChanges`), so the pending change is one of the pair.
      cancelledChanges.push(pending[oppositeIndex] as CardTagChange)
      updated = pending.filter((_, index) => index !== oppositeIndex)
    }
  }
  return { changes: updated ?? untouchedChanges(changes), addedChanges, cancelledChanges }
}

/**
 * Apply a set-section action (move a card to a section) with "latest wins" semantics,
 * mirroring {@link consolidateSetFinish}:
 * - Removes any existing set-section for the same card from the changelog
 * - Does not add a new change if `section` equals `originalSection` (card restored to its section)
 * - Otherwise adds the new set-section change
 */
export function consolidateSetSection(
  changes: readonly ChangeEvent[],
  cardName: string,
  section: string,
  originalSection: string,
  cardId?: number,
): ConsolidateResult {
  return consolidateLatestWins(changes, cardName, cardId, {
    action: 'set-section',
    changed: section !== originalSection,
    create: () => createSetSectionChange(cardName, section, cardId),
  })
}

/**
 * Replay the section-structural changes (add/remove/rename-section) over an original section
 * order to derive the current order. Card-level changes are ignored. Because this is a pure
 * function of the original order plus the live change list, the result stays correct across
 * undo without any separate reconciliation — the same way card data is replayed from `original`.
 */
export function replaySectionOrder(
  originalOrder: readonly string[],
  changes: readonly ChangeEvent[],
): string[] {
  let order = [...originalOrder]
  for (const c of changes) {
    if (c.action === 'add-section') {
      if (!order.includes(c.section)) order.push(c.section)
    } else if (c.action === 'remove-section') {
      order = order.filter((s) => s !== c.section)
    } else if (c.action === 'rename-section') {
      order = order.map((s) => (s === c.section ? c.newSection : s))
    }
  }
  return order
}

/**
 * Whether each action reads as a gain (green/+) or a loss (red/−) in the
 * change lists. `unset-commander`, `remove-section` and `move-from` are
 * destructive like `remove`; a `move-to` lands a copy here, so it is a gain.
 * The `satisfies` makes a new {@link ChangeAction} a compile error until it
 * has a row.
 */
const ADDITIVE_ACTIONS = {
  add: true,
  remove: false,
  'set-commander': true,
  'unset-commander': false,
  'set-finish': true,
  'set-printing': true,
  'set-language': true,
  'set-note': true,
  'set-label': true,
  'add-tag': true,
  'remove-tag': false,
  'move-from': false,
  'move-to': true,
  'add-section': true,
  'remove-section': false,
  'rename-section': true,
  'set-section': true,
  'set-categories': true,
  'rename-category': true,
  'set-category-order': true,
} as const satisfies Record<ChangeAction, boolean>

/** Check if a change is additive (green) or destructive (red) */
export function isAdditiveChange(action: ChangeAction): boolean {
  return ADDITIVE_ACTIONS[action]
}

/**
 * The loosely-typed printing fields the annotation formatters read. Deliberately
 * `string` rather than the `Finish` / `Condition` / `CardLanguage` unions: the
 * same annotation is rendered from a {@link ChangeEvent} (typed) and from the
 * loose descriptor fields the display adapters hand it. One widened parameter
 * is what lets both go through this single implementation
 * instead of the mirrored copy `src/site/changelog-format.ts` used to carry.
 */
export type PrintingAnnotationInput = {
  set?: string
  collectorNumber?: string
  finish?: string
  condition?: string
  language?: string
}

/**
 * Format the ` [finish] [condition] [lang]` suffix shared by printing
 * annotations and the set-printing description. Empty when all three are at
 * their defaults — `nonfoil`, `en`, and `NM` *or* the `NONE` that clears a
 * grade, neither of which a card line writes either, so a changelog line reads
 * exactly like the line it produced.
 *
 * This is the loose boundary: the strings arrive from typed {@link ChangeEvent}s
 * and from the display adapters' loose descriptor fields, so each is narrowed to
 * its vocabulary here rather than trusted downstream. A value outside the vocabulary is dropped — writing it would put
 * a token into the file that `parseCardLine` refuses to read back.
 */
export function formatFinishConditionTail(
  finish?: string,
  condition?: string,
  language?: string,
): string {
  return formatTokenTail({
    finish: isFinish(finish) ? finish : undefined,
    condition: isConditionUpdate(condition) ? condition : undefined,
    language: language !== undefined && isCardLanguage(language) ? language : undefined,
  })
}

/**
 * Format the ` (SET:CN) [finish] [condition] [lang]` annotation tail used in
 * changelog lines and entry descriptions. Empty when none of the fields are set.
 */
export function formatPrintingAnnotation(change: PrintingAnnotationInput): string {
  return (
    formatTokenTail({ printing: resolvePrinting(change.set, change.collectorNumber) }) +
    formatFinishConditionTail(change.finish, change.condition, change.language)
  )
}

/**
 * Format the ` {preposition} {Board}` suffix used in add/remove changelog lines
 * and entry descriptions. Empty for the default main board (or when unspecified),
 * so an ordinary deck change still reads `Added Lightning Bolt`, while a sideboard
 * or maybeboard change reads `Added Lightning Bolt to Sideboard` (adds) or
 * `Removed Lightning Bolt from Sideboard` (removes).
 */
export function formatBoardAnnotation(
  board: Board | undefined,
  preposition: 'to' | 'from',
): string {
  if (!board || board === 'Main') return ''
  return ` ${preposition} ${board}`
}

/** What a `set-printing` line says when the change pins no printing. */
// i18n-exempt: a `.changes.md` prose fragment — persisted English, hashed by its `.sha256` sidecar
const NO_SPECIFIC_PRINTING = 'no specific printing'

type FormatChangeOptions = {
  tense: 'present' | 'past'
  /**
   * Wrap the card name in double quotes (e.g. `Added "Lightning Bolt" to Sideboard`).
   * Used by the changelog writer so persisted lines have an unambiguous boundary
   * between the card name and trailing annotations like ` to Sideboard`. Display
   * formatters leave this off.
   */
  quoteCardName?: boolean
}

/**
 * Serialize a change event as a `.changes.md` line body. **Persistence only —
 * English by contract. This function must never be localized, and this module
 * must never import `src/i18n`** (asserted by the persistence-fence scan in
 * `test/unit/i18n-conventions.test.ts`).
 *
 * The bytes it produces are a data format, not prose:
 *
 * - The line sits beside the typed event `changelog-blocks.ts` persists in the
 *   entry's `ritual-changes` block; the live reader never re-parses the prose,
 *   but the prose is still the git-diffable record collaborators read, and its
 *   English verbs (`Added` / `Removed` / `Set` / `Unset`) and English language
 *   names from `LANGUAGE_PARSE_NAMES` are what every other copy of the file
 *   was written with. A translated line would be a spurious diff, not a record.
 * - `.sha256` sidecars hash the exact bytes, so a locale-dependent line would
 *   make `detect-changes` report spurious edits on a machine with a different
 *   `LANG`.
 * - The files are git-diffable and shared between collaborators whose UI
 *   locales need not agree.
 *
 * Display is a separate concern with a separate implementation: `changeMessage`
 * in `src/change-message.ts` is the **single** renderer for every user-facing
 * surface (CLI, public site, admin). Do not add a display caller here.
 */
export function formatChangeCore(change: ChangeEvent, opts: FormatChangeOptions): string {
  const { tense } = opts
  // Section-meta changes (add/remove/rename-section) carry no card, so guard the reads.
  const cardId = 'cardId' in change ? change.cardId : undefined
  const cardName = 'cardName' in change ? change.cardName : ''
  const idInfo = cardId !== undefined ? ` &${cardId}` : ''
  const name = opts.quoteCardName ? `"${cardName}"` : cardName

  switch (change.action) {
    case 'add':
    case 'remove': {
      const ann = formatPrintingAnnotation(change)
      const boardInfo = formatBoardAnnotation(change.board, change.action === 'add' ? 'to' : 'from')
      const verb =
        change.action === 'add'
          ? tense === 'past'
            ? 'Added'
            : 'Add'
          : tense === 'past'
            ? 'Removed'
            : 'Remove'
      return `${verb} ${name}${ann}${boardInfo}${idInfo}`
    }
    case 'set-commander':
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `Set ${name} as commander${idInfo}`
    case 'unset-commander':
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `Unset ${name} as commander${idInfo}`
    case 'set-finish':
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `Set ${name} finish to ${change.finish}${idInfo}`
    case 'set-printing': {
      const printingDesc =
        change.set && change.collectorNumber
          ? `${printingLabel(change.set, change.collectorNumber)}${formatFinishConditionTail(change.finish, change.condition, change.language)}`
          : NO_SPECIFIC_PRINTING
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `Set ${name} printing to ${printingDesc}${idInfo}`
    }
    case 'set-language':
      // A decoded event's code is data from a file: one outside the vocabulary
      // writes as itself rather than as `undefined`.
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `Set language of ${name} to ${PARSE_NAME_BY_CODE.get(change.language) ?? change.language}${idInfo}`
    case 'set-note': {
      if (change.note === '') {
        const clearVerb = tense === 'past' ? 'Cleared' : 'Clear'
        // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
        return `${clearVerb} note on ${name}${idInfo}`
      }
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `Set note on ${name}${idInfo} to "${change.note}"`
    }
    case 'set-label': {
      if (change.labels.length === 0) {
        const clearVerb = tense === 'past' ? 'Cleared' : 'Clear'
        // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
        return `${clearVerb} labels on ${name}${idInfo}`
      }
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `Set labels on ${name}${idInfo} to [${formatLabelOverride(change.labels)}]`
    }
    case 'add-tag': {
      const verb = tense === 'past' ? 'Added' : 'Add'
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `${verb} tag "${change.tag}" to ${name}${idInfo}`
    }
    case 'remove-tag': {
      const verb = tense === 'past' ? 'Removed' : 'Remove'
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `${verb} tag "${change.tag}" from ${name}${idInfo}`
    }
    case 'move-from': {
      const ann = formatPrintingAnnotation(change)
      const verb = tense === 'past' ? 'Moved' : 'Move'
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `${verb} ${name}${ann}${idInfo} to ${listRefLabel(change.to)}`
    }
    case 'move-to': {
      const ann = formatPrintingAnnotation(change)
      const verb = tense === 'past' ? 'Moved' : 'Move'
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `${verb} ${name}${ann}${idInfo} from ${listRefLabel(change.from)}`
    }
    case 'add-section':
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `${tense === 'past' ? 'Added' : 'Add'} section "${change.section}"`
    case 'remove-section':
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `${tense === 'past' ? 'Removed' : 'Remove'} section "${change.section}"`
    case 'rename-section':
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `${tense === 'past' ? 'Renamed' : 'Rename'} section "${change.section}" to "${change.newSection}"`
    case 'set-section':
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `${tense === 'past' ? 'Moved' : 'Move'} ${name} to section "${change.section}"${idInfo}`
    case 'set-categories': {
      if (change.categories.length === 0) {
        const clearVerb = tense === 'past' ? 'Cleared' : 'Clear'
        // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
        return `${clearVerb} categories of ${name}`
      }
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `Set categories of ${name} to ${formatCardCategories(change.categories)}`
    }
    case 'rename-category':
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `${tense === 'past' ? 'Renamed' : 'Rename'} category "${change.category}" to "${change.newCategory}"`
    case 'set-category-order': {
      if (change.order.length === 0) {
        // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
        return `${tense === 'past' ? 'Cleared' : 'Clear'} category order`
      }
      // i18n-exempt: a `.changes.md` prose line — persisted English, hashed by its `.sha256` sidecar
      return `Set category order to ${formatCardCategories(change.order)}`
    }
    default:
      return unhandledChangeAction(change)
  }
}

/**
 * Name a list the way a changelog line names it (`Deck 'Standard Burn'`).
 *
 * English by contract for the same reason as {@link formatChangeCore}: it is
 * spliced into persisted `Moved "X" to Deck 'Y'` lines.
 */
function listRefLabel(ref: ListRef): string {
  // i18n-exempt: spliced into a persisted `.changes.md` move line (see formatChangeCore)
  if (ref.type === 'deck') return `Deck '${ref.name}'`
  // i18n-exempt: spliced into a persisted `.changes.md` move line (see formatChangeCore)
  if (ref.type === 'collection') return `Collection '${ref.name}'`
  // i18n-exempt: spliced into a persisted `.changes.md` move line (see formatChangeCore)
  return `Wanted list '${ref.name}'`
}
