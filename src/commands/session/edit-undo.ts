import type {
  ChangeEvent,
  ConsolidateManyResult,
  ConsolidateResult,
} from '../../changes/change-event'
import { isSetCategoriesFor } from '../../changes/change-event'
import type { CardArtEdit, DepartedArt } from './art'
import type { CategoryEdit } from './categories'
import { foldCategoryCardName } from '../../card/card-categories'
import { t } from '../../i18n/t'
import type { DeckCopyRecord } from './deck-discard'
import type { CardSessionContext, SessionAddItem, SessionChangeItem } from './strategy'

/**
 * The linear undo stack for edit-mode operations, shared by the flat-list
 * (collection/wanted) and deck sessions. Each operation records the inverse
 * changes that restore the pre-operation model state plus its session-changelog
 * footprint; the sessions differ only in how they apply changes and reclaim
 * released card ids, so those steps stay in their own modules.
 */

/** One edit-mode operation, with everything needed to undo it. */
export type EditUndoEntry = {
  /** The card id the operation targeted. */
  cardId: number
  /**
   * The card the operation targeted, by name. Kept alongside the id because the
   * id alone is not an identity: a removal releases its `&N` to the pool and a
   * later add takes it, so "is this row's card still here" has to compare the
   * name too — see {@link listSessionChangeItems}.
   */
  cardName: string
  /** What the operation did — picks the icon in the session-changes list. */
  kind: 'edit' | 'removal' | 'move'
  /** Short description for the Undo Last Edit menu item, e.g. `printing on Sol Ring`. */
  label: string
  /** Inverse changes that restore the pre-operation state, applied in order. */
  inverse: ChangeEvent[]
  /** Changelog events this operation added; removed again on undo. */
  addedToChangelog: ChangeEvent[]
  /** Changelog events this operation displaced; restored on undo. */
  removedFromChangelog: ChangeEvent[]
  /**
   * For removals and moves: the entry/line id the undo restores. When a line
   * added since holds it, that line moves to a fresh id.
   */
  reclaimId?: number
  /** With {@link reclaimId}: the custom art the line left with. */
  departedArt?: DepartedArt
  /**
   * For moves: the line's session-add records, which the move takes out of the
   * discard menus and its undo puts back. Without them a line added this session
   * would count as one from disk once its move was undone.
   */
  departedAdds?: DepartedAdds
  /**
   * For a Set Custom Art edit: the card's art before it, re-staged on undo
   * (`ref: null` when it had none). The same {@link CardArtEdit} the prompt
   * resolves to — an undo stages a prior state exactly the way the action
   * staged the new one — and wrapped rather than a bare `CardArtRef | null`, so
   * "no art to put back" and "this operation is not an art edit" stay different
   * things.
   */
  restoreArt?: CardArtEdit
  /**
   * For an Edit Categories action: the categories the card had before it,
   * re-staged on undo as its own `set-categories` event. Wrapped like
   * {@link restoreArt}, so "restore an empty list" and "this is not a category
   * edit" stay different things. The model's `apply` cannot carry it — the
   * three apply engines treat category actions as no-ops — which is why it
   * travels outside {@link inverse}.
   */
  restoreCategories?: CategoryEdit
}

/** The session-add records a moved line leaves with. */
export type DepartedAdds = {
  /** The deck copies added this session; empty for a flat list, whose record is the id alone. */
  copies: DeckCopyRecord[]
  /** Whether the line itself was created this session. */
  createdLine: boolean
}

/** The changelog footprint of one operation, as undo-entry fields. */
export type ChangelogDelta = Pick<EditUndoEntry, 'addedToChangelog' | 'removedFromChangelog'>

/** The changelog additions/removals of a consolidation, as undo-entry fields. */
export function changelogDelta(result: ConsolidateResult): ChangelogDelta {
  return {
    addedToChangelog: result.addedChange ? [result.addedChange] : [],
    removedFromChangelog: result.cancelledChange ? [result.cancelledChange] : [],
  }
}

/** The changelog footprint of a many-event consolidation, as undo-entry fields. */
export function changelogDeltaMany(result: ConsolidateManyResult): ChangelogDelta {
  return {
    addedToChangelog: result.addedChanges,
    removedFromChangelog: result.cancelledChanges,
  }
}

/**
 * Replace the session changelog, keeping `lastChangeIndex` on the event it
 * named: Edit Last and Add Exact Copy reach the last add by position, and an
 * event dropped ahead of it would leave them on another card's event.
 */
export function replaceSessionChanges(ctx: CardSessionContext, next: ChangeEvent[]): void {
  const last = ctx.lastChangeIndex === null ? undefined : ctx.sessionChanges[ctx.lastChangeIndex]
  ctx.sessionChanges = next
  if (last === undefined) return
  const index = next.findIndex((c) => c.id === last.id)
  ctx.lastChangeIndex = index === -1 ? null : index
}

/** Swap an undo entry's changelog footprint back out of the session changelog. */
export function swapUndoChangelog(ctx: CardSessionContext, undo: EditUndoEntry): void {
  const addedIds = new Set(undo.addedToChangelog.map((c) => c.id))
  replaceSessionChanges(ctx, [
    ...ctx.sessionChanges.filter((c) => !addedIds.has(c.id)),
    ...undo.removedFromChangelog,
  ])
}

/**
 * Why the edit operation at `index` cannot be undone out of order, or null when
 * a targeted undo is safe. An operation is blocked while a newer operation
 * touches the same card: its inverse would clobber the newer state, so the
 * same-card operations must be discarded newest-first. The newest operation for
 * any card is never blocked.
 *
 * "The same card" is the `&N` for every line edit — but a **category** edit is
 * the one operation keyed by card NAME: it restores a whole-list
 * `set-categories` for that name, which covers every line carrying it. Two
 * lines of one name (two printings in a collection, two sections in a deck) have
 * different ids and would otherwise both look unblocked, so undoing the older
 * one would silently overwrite the newer assignment in the sidecar.
 */
export function targetedUndoBlocker(entries: EditUndoEntry[], index: number): string | null {
  const target = entries[index]
  if (!target) return t('cli.edit.undoBlockedGone')
  const targetName = foldCategoryCardName(target.cardName)
  for (let later = entries.length - 1; later > index; later--) {
    const newer = entries[later]!
    const sameCategorySubject =
      target.restoreCategories !== undefined &&
      newer.restoreCategories !== undefined &&
      foldCategoryCardName(newer.cardName) === targetName
    if (newer.cardId === target.cardId || sameCategorySubject) {
      return t('cli.edit.undoBlockedNewer', { label: newer.label })
    }
  }
  return null
}

/**
 * Whether `cardId` still names the card called `name` in the live list. An id is
 * not an identity on its own: removals release their `&N` and later adds take it
 * back, so every "can this row's card be edited" question compares both.
 */
export type SameCardCheck = (cardId: number, name: string) => boolean

/**
 * The unified View Session Changes list: the session's adds (each discardable
 * at any time) followed by its edit-mode operations (each discardable unless a
 * newer operation touches the same card). Indices align with the concatenation
 * of the two underlying arrays, so a chosen index maps straight back to an
 * add-discard or a targeted edit undo.
 */
export function listSessionChangeItems(
  adds: SessionAddItem[],
  editUndo: EditUndoEntry[],
  isSameCard: SameCardCheck,
): SessionChangeItem[] {
  return [
    ...adds.map((add): SessionChangeItem => ({
      label: `➕ ${t('cli.edit.sessionAdd', { label: add.label })}`,
      editable: add.cardId !== undefined && isSameCard(add.cardId, add.name),
    })),
    ...editUndo.map((entry, index): SessionChangeItem => {
      // Two spaces after the icon: variation-selector emoji render double-wide.
      const icon = entry.kind === 'removal' ? '🗑️' : entry.kind === 'move' ? '📤' : '✏️'
      const label = `${icon}  ${entry.label}`
      const blocked = targetedUndoBlocker(editUndo, index)
      // Only a field edit leaves a line behind — a removal or a move took the
      // card away — and even then the id must still name the same card, since a
      // removal elsewhere in the session may have handed it to a later add.
      const item: SessionChangeItem = {
        label,
        editable: entry.kind === 'edit' && isSameCard(entry.cardId, entry.cardName),
      }
      return blocked === null ? item : { ...item, blocked }
    }),
  ]
}

/**
 * The card id the session change at `index` targets, over the same
 * adds-then-edits concatenation {@link listSessionChangeItems} renders. Only
 * meaningful for a row that screen marked `editable`: a removal's id may since
 * have been reissued to a different card, and a discarded add's names nothing.
 */
export function sessionChangeCardId(
  adds: SessionAddItem[],
  editUndo: EditUndoEntry[],
  index: number,
): number | undefined {
  return index < adds.length ? adds[index]?.cardId : editUndo[index - adds.length]?.cardId
}

/**
 * The ids of the events naming `cardId` since the last `remove` or `move-from`
 * of it. A freed `&N` is reused, so what comes before may be an earlier line's,
 * and its departure must stay in the history whatever becomes of the line
 * holding the id now. For a line added this session these are all its events.
 * A deck line from disk can also have lost single copies: its own earlier
 * events then come before the last `remove` ({@link foldOutCardChanges}).
 */
export function currentLineEventIds(changes: readonly ChangeEvent[], cardId: number): Set<string> {
  const departed = changes.findLastIndex(
    (c) => (c.action === 'remove' || c.action === 'move-from') && c.cardId === cardId,
  )
  return new Set(
    changes
      .slice(departed + 1)
      .filter((c) => 'cardId' in c && c.cardId === cardId)
      .map((c) => c.id),
  )
}

/**
 * The session ids a discard may re-pack: not the ones an earlier line left this
 * session. Its departure names the number in the changelog, so a line whose add
 * comes before that departure must not move onto it.
 */
export function repackableIds(ids: readonly number[], changes: readonly ChangeEvent[]): number[] {
  const departed = new Set(
    changes.flatMap((c) =>
      (c.action === 'remove' || c.action === 'move-from') && c.cardId !== undefined
        ? [c.cardId]
        : [],
    ),
  )
  return ids.filter((id) => !departed.has(id))
}

/**
 * Session-add records in the order their `add` events stand in the changelog,
 * for a line that rejoins them when its move is undone: Undo Last Add takes the
 * last record. The n-th record of an id is the n-th add of it.
 */
export function inAddOrder<T>(
  records: readonly T[],
  cardIdOf: (record: T) => number,
  changes: readonly ChangeEvent[],
): T[] {
  const positions = new Map<number, number[]>()
  changes.forEach((c, index) => {
    if (c.action !== 'add' || c.cardId === undefined) return
    positions.set(c.cardId, [...(positions.get(c.cardId) ?? []), index])
  })
  return records
    .map((record) => ({
      record,
      position: positions.get(cardIdOf(record))?.shift() ?? changes.length,
    }))
    .sort((a, b) => a.position - b.position)
    .map(({ record }) => record)
}

/** {@link foldOutCardChanges}' split of a session changelog. */
export type ChangelogFold = { kept: ChangeEvent[]; displaced: ChangeEvent[] }

/**
 * The `goneCardName` half of a {@link FoldOptions}, as a spreadable partial: an
 * absent key means another line of the name survives, so its name-keyed
 * category events must stay in the changelog.
 */
export type GoneCardName = Pick<FoldOptions, 'goneCardName'>

/** Options for {@link foldOutCardChanges}. */
export type FoldOptions = {
  /**
   * Keep the card's `add` events. A move keeps them so the changelog balances
   * (add + move out); a removal folds them along with everything else.
   */
  keepAdds: boolean
  /**
   * The card's name, given ONLY when the list holds no other line of that name
   * after the operation. A `set-categories` event carries no `cardId` — it is
   * keyed by name and covers every line of it — so an id-only fold would leave
   * `Set categories of "X" to …` in the changelog for a card the list no longer
   * holds. Passing the name folds those events out too; they come back with the
   * rest of `displaced` if the operation is undone.
   *
   * Left out while another line of the name survives: the assignment still
   * applies to it.
   */
  goneCardName?: string
}

/**
 * Split the session changelog around a line-level operation on `cardId`: the
 * card's earlier events are moot once the line is removed or moved, so they
 * fold out (`displaced`, restored again if the operation is undone) and the
 * rest stay (`kept`). The single home of this predicate — the removal and
 * move flows in both list modules consume it rather than hand-writing the
 * filter and its negation.
 */
export function foldOutCardChanges(
  changes: ChangeEvent[],
  cardId: number,
  options: FoldOptions,
): ChangelogFold {
  const current = currentLineEventIds(changes, cardId)
  const kept: ChangeEvent[] = []
  const displaced: ChangeEvent[] = []
  const goneName =
    options.goneCardName === undefined ? undefined : foldCategoryCardName(options.goneCardName)
  for (const change of changes) {
    // Edits always leave with their line, one made before a deck copy's removal
    // included: left behind, it would be taken for an edit of the next line of
    // the card to get this id. An earlier line's went when that line did.
    const isEdit =
      change.action !== 'add' && change.action !== 'remove' && change.action !== 'move-from'
    const targetsCard =
      current.has(change.id) || (isEdit && 'cardId' in change && change.cardId === cardId)
    const targetsGoneName = goneName !== undefined && isSetCategoriesFor(change, goneName)
    if (targetsGoneName) displaced.push(change)
    else if (targetsCard && !(options.keepAdds && change.action === 'add')) displaced.push(change)
    else kept.push(change)
  }
  return { kept, displaced }
}
