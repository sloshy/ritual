import type { DroppedNote } from '../list/move-staging'
import type { SaveEffect } from '../changes/save-effects'
import type { CommitResult } from './commit'
import { type EditorStatusMessage, statusMessage } from './editor-status'
import { readSyncMessage } from '../sync/message'

/** A save route's answer, as far as the editor reads it. */
export type SaveResponse = {
  success: boolean
  message?: string
  conflict?: boolean
  contentHash?: string
  /** Notes discarded by the destination side of this save's cross-list moves. */
  droppedNotes?: DroppedNote[]
  /**
   * What the save did to individual card lines, ids resolved. Read for the `&N`
   * a line ended up with — the editor's optimistic ids are not binding, and the
   * serializer renumbers a line whose number another entry claimed first.
   */
  effects?: SaveEffect[]
  /**
   * Categories-sidecar trouble the save reported (`save-helpers.ts`'s
   * `categoryWarnings`), already rendered server-side.
   */
  categoryWarnings?: string[]
  /**
   * Card names whose categories this save pruned (`save-helpers.ts`'s
   * `prunedCategories`). It names the other lists' prunes too when the save
   * rewrote them for a cross-list move.
   */
  prunedCategories?: string[]
}

/** A JSON object, read field by field. */
type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether `value` is absent or an array whose every item passes `item`. */
function isOptionalArrayOf(value: unknown, item: (entry: unknown) => boolean): boolean {
  return value === undefined || (Array.isArray(value) && value.every(item))
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

/** An effect the model can follow: its action, an integer `&N`, a name, an integer `previousCardId` when present. */
function isSaveEffect(value: unknown): boolean {
  if (!isObject(value)) return false
  const { action, cardId, name, previousCardId } = value
  return (
    (action === 'added' || action === 'removed' || action === 'updated') &&
    Number.isInteger(cardId) &&
    isString(name) &&
    (previousCardId === undefined || Number.isInteger(previousCardId))
  )
}

function isDroppedNote(value: unknown): boolean {
  return (
    isObject(value) &&
    isString(value.cardName) &&
    isString(value.note) &&
    (value.cardId === undefined || Number.isInteger(value.cardId))
  )
}

/**
 * The save route's answer, or null when the body is not one: an object whose
 * `success` is a boolean, and on success a non-empty `contentHash`, integer
 * `&N`s in its `effects`, and string lists where it names cards or warnings.
 */
export function parseSaveResponse(raw: unknown): SaveResponse | null {
  if (!isObject(raw) || typeof raw.success !== 'boolean') return null
  const { contentHash, effects, droppedNotes, categoryWarnings, prunedCategories } = raw
  if (raw.success && (!isString(contentHash) || contentHash === '')) return null
  if (
    !isOptionalArrayOf(effects, isSaveEffect) ||
    !isOptionalArrayOf(droppedNotes, isDroppedNote) ||
    !isOptionalArrayOf(categoryWarnings, isString) ||
    !isOptionalArrayOf(prunedCategories, isString)
  ) {
    return null
  }
  // Every field the editor reads was checked above.
  return raw as SaveResponse
}

/** The body as JSON, or undefined when it is not JSON. */
async function jsonBody(resp: Response): Promise<unknown> {
  try {
    return (await resp.json()) as unknown
  } catch {
    return undefined
  }
}

/**
 * Post one save and say what it came to. Never rejects, and writes nothing:
 * the editor words the status from the result. An answer that is not a save
 * answer (a body that fails {@link parseSaveResponse}) is a failed save.
 */
export async function saveEditorChanges(endpoint: string, body: unknown): Promise<CommitResult> {
  let resp: Response
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    })
  } catch {
    return { kind: 'failed', message: statusMessage('ui.editor.saveRequestFailed') }
  }
  const data = parseSaveResponse(await jsonBody(resp))
  // `data.message` is prose the server authored: English, plus the key and
  // (possibly nested) params it was rendered from. The status holds the whole
  // message, so it relabels on a language switch like the editor's own, and
  // falls back to the English for a key this bundle does not know.
  if (resp.status === 409 || data?.conflict === true) {
    const server = data === null ? null : serverStatus(data)
    return { kind: 'failed', message: server ?? statusMessage('ui.editor.saveConflict') }
  }
  if (data === null) return { kind: 'failed', message: statusMessage('ui.editor.saveFailed') }
  if (!data.success || data.contentHash === undefined) {
    return { kind: 'failed', message: serverStatus(data) ?? statusMessage('ui.editor.saveFailed') }
  }
  return {
    kind: 'saved',
    contentHash: data.contentHash,
    effects: data.effects ?? [],
    prunedCategories: data.prunedCategories ?? [],
    // The notices are held as data and rendered with the status, so a
    // language switch relabels them with the sentence around them. The
    // server's own sidecar warnings arrive as English sentences and stay so.
    notices: {
      droppedNotes: data.droppedNotes,
      prunedCategories: data.prunedCategories,
      categoryWarnings: data.categoryWarnings,
    },
  }
}

/**
 * The server's own sentence as a status, held as the message it sent — a save
 * refusal's params may nest (each change it names is a message of its own), so
 * it is rendered by `renderSyncMessage`, which falls back to the English for a
 * key this bundle does not know.
 */
function serverStatus(data: SaveResponse): EditorStatusMessage | null {
  const carried = readSyncMessage(data)
  if (carried === null || carried.message === '') return null
  return { kind: 'message', message: carried }
}
