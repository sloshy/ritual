/**
 * The guards on what the editor's requests answer: a list save route's success
 * body (`POST /api/{type}/{slug}/save`), the fields the editor follows, and
 * whether a body carries a content hash. Checked off untyped JSON. A leaf:
 * plain module, no Solid, types only from the server.
 */

import { isCardIdValue, isPlaceholderId } from '../../changes/change-event-decode'
import { isRecord } from '../../util/json'
import type { ListLoadStamp } from '../api/load-results'
import type { ListSaveResponse } from '../api/list-save'

/** A body that carries the content hash a save needs (a whole list's load, a landed save). */
export type WithContentHash = Required<Pick<ListLoadStamp, 'contentHash'>>

/** A landed save's body, as far as the editor reads it. */
export type ListSaveAnswer = Pick<ListSaveResponse, 'success' | 'contentHash'> &
  Partial<
    Pick<
      ListSaveResponse,
      | 'effects'
      | 'assignedIds'
      | 'copiesApart'
      | 'linesCombined'
      | 'categoryWarnings'
      | 'prunedCategories'
    >
  >

/** Whether `body` is an object carrying a non-empty string `contentHash`. */
export function hasContentHash(body: unknown): body is WithContentHash {
  return isRecord(body) && typeof body.contentHash === 'string' && body.contentHash !== ''
}

/** Whether `value` is absent or an array whose every item passes `item`. */
function isOptionalArrayOf(value: unknown, item: (entry: unknown) => boolean): boolean {
  return value === undefined || (Array.isArray(value) && value.every(item))
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

/** An effect as far as the editor reads it: what was done, and to which `&N`. */
function isSaveEffect(value: unknown): boolean {
  return isRecord(value) && isString(value.action) && isCardIdValue(value.cardId)
}

/** An assignment the model can follow: a negative placeholder, and a positive `&N`. */
function isAssignedId(value: unknown): boolean {
  return isRecord(value) && isPlaceholderId(value.placeholder) && isCardIdValue(value.cardId)
}

/** A copy kept apart: the number it named, and the `&N` of its own line. */
function isCopyApart(value: unknown): boolean {
  return isRecord(value) && Number.isInteger(value.named) && isCardIdValue(value.cardId)
}

/** A combine the model can follow: both `&N`s and the copies moved integers, and a card name. */
function isLineCombine(value: unknown): boolean {
  if (!isRecord(value)) return false
  const { cardName, survivorId, foldedId, quantity } = value
  return isString(cardName) && [survivorId, foldedId, quantity].every((n) => Number.isInteger(n))
}

/**
 * Whether `raw` is a landed save's answer: `success: true`, a non-empty
 * `contentHash`, integers in its `effects`, `assignedIds` and `copiesApart`, and string lists where it
 * names cards or warnings. The lists may be absent: only what is sent is
 * checked.
 */
export function isListSaveAnswer(raw: unknown): raw is ListSaveAnswer {
  if (!isRecord(raw) || raw.success !== true) return false
  const { effects, assignedIds, copiesApart, linesCombined, categoryWarnings, prunedCategories } =
    raw
  return (
    hasContentHash(raw) &&
    isOptionalArrayOf(effects, isSaveEffect) &&
    isOptionalArrayOf(assignedIds, isAssignedId) &&
    isOptionalArrayOf(copiesApart, isCopyApart) &&
    isOptionalArrayOf(linesCombined, isLineCombine) &&
    isOptionalArrayOf(categoryWarnings, isString) &&
    isOptionalArrayOf(prunedCategories, isString)
  )
}
