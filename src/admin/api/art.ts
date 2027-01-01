import { hashPath } from '../../changes/content-hash'
import { cardIdState, writeCardIds, type NumberedList } from '../../list/numbered-lines'
import {
  artSidecarPath,
  cardArtFilePath,
  cardArtToRecord,
  isCardArtRefError,
  loadCardArt,
  parseCardArtRef,
  saveCardArt,
  type CardArtRecord,
  type CardArtRef,
} from '../../list/card-art'
import { getArtDir } from '../../config/ritual-config'
import { workspaceListTypeNoun } from '../../list/list-type'
import { dirForType } from '../../list/resolve-list'
import { apiHandler } from '../utils'
import { resolveListFile } from './list-info'
import { apiMessage, apiText, isApiMessage, type ApiMessage } from '../../api/result'
import { apiError, badRequest, nestedRefusal, readJsonObjectBody } from '../../api/http'
import { isSyncMessage, type SyncMessage } from '../../sync/message'
import {
  autoCommitAndPush,
  unwrittenCardRefusal,
  validateContentHash,
  type GitWarningFields,
} from './save-helpers'
import { parseListTarget } from './target'
import { saveDraftRetrying } from '../../save/draft'
import { diskFiles, readExisting } from '../../save/files'

/**
 * `PUT /api/art/:type/:slug` — set or clear one card's custom art.
 *
 * Custom art is list *metadata*, like the primer sidecar: it is written
 * immediately and directly, with no change event, no changelog entry, and no
 * `contentHash` round trip. Card lines and the `<list>.art.json` sidecar are
 * disjoint, so the write is safe alongside an editor's pending card edits. The
 * list file is touched only to write the `&N`s of a list whose target line has
 * none yet, and the response then says so (`listNumbered`).
 *
 * The read side lives here too ({@link listArtRecord}), so the shape the load
 * routes hand out and the shape this route writes cannot drift.
 */

/** `PUT /api/art/:type/:slug` request body. `art: null` clears the card's art. */
export type CardArtSaveRequest = {
  /** The card line's `&N` id, which must exist in the list. */
  cardId: number
  art: CardArtRef | null
  /**
   * The hash of the load that reported `cardId`; the write is refused when the
   * file has changed since. Required when the line has no `&N` in the file yet:
   * the number then names it in that one version alone.
   */
  contentHash?: string
}

/** `PUT /api/art/:type/:slug` success body. */
export type CardArtSaveResponse = ApiMessage &
  GitWarningFields & {
    success: true
    slug: string
    cardId: number
    /** The reference now stored for the card, or `null` when it was cleared. */
    art: CardArtRef | null
    /**
     * The list file was written too: the card's line had no `&N` in it yet, only
     * the one the load answered. Omitted when the file was left alone.
     */
    listNumbered?: NumberedList
  }

/**
 * Validate an untrusted request body into a {@link CardArtSaveRequest}, or
 * return the message explaining the refusal. Unknown keys are refused so a
 * typo cannot look like a successful write that changed nothing.
 */
export function parseCardArtSaveBody(
  raw: Record<string, unknown>,
): CardArtSaveRequest | SyncMessage {
  for (const key of Object.keys(raw)) {
    if (key !== 'cardId' && key !== 'art' && key !== 'contentHash') {
      return apiMessage('admin.api.art.unknownField', { field: key })
    }
  }
  if (typeof raw.cardId !== 'number' || !Number.isSafeInteger(raw.cardId) || raw.cardId < 1) {
    return apiMessage('admin.api.art.cardIdInvalid')
  }
  if (raw.contentHash !== undefined && typeof raw.contentHash !== 'string') {
    return apiMessage('admin.api.art.contentHashInvalid')
  }
  const version = raw.contentHash === undefined ? {} : { contentHash: raw.contentHash }
  if (!('art' in raw)) return apiMessage('admin.api.art.artRequired')
  if (raw.art === null) return { cardId: raw.cardId, art: null, ...version }
  const ref = parseCardArtRef(raw.art)
  if (isCardArtRefError(ref)) return ref.error
  return { cardId: raw.cardId, art: ref, ...version }
}

/** {@link listArtRecord}'s inputs — see its doc comment. */
export type ListArtRecordOptions = {
  /**
   * The ids the response carries, i.e. what to project. A filtered or paged
   * load narrows this; it is not the list's id space.
   */
  cardIds: Iterable<number | undefined>
  /**
   * Every id the *whole* list holds, filter and paging ignored. Sidecar entries
   * outside it point at cards that no longer exist and are reported as a
   * warning; omitting it skips the check.
   */
  knownCardIds?: ReadonlySet<number>
}

/** What a load body carries about a list's custom art. */
export type ListArtRecord = {
  /** The sidecar's entries for the ids in the body; absent when there are none. */
  customArt?: CardArtRecord
  /**
   * What was wrong with the sidecar, if anything. Deliberately **not** the load
   * body's `warnings`: that channel is unreadable *card lines*, and the save
   * routes refuse a baseline that has any. Art is display metadata living in a
   * file no card save writes, so an unreadable sidecar must never make a list
   * unsaveable. Absent when the sidecar was clean.
   */
  artWarnings?: string[]
}

/**
 * A list's custom art in the shape the load routes return.
 *
 * An unreadable sidecar's message and any orphaned entries come back as
 * {@link ListArtRecord.artWarnings} — the load still answers with the list,
 * since art is display metadata and never blocks editing. The orphan check runs
 * against the whole list rather than the projected page: a paged load must not
 * report every card it did not ask for as missing.
 */
export async function listArtRecord(
  filePath: string,
  options: ListArtRecordOptions,
): Promise<ListArtRecord> {
  const loaded = await loadCardArt(diskFiles, filePath, { knownCardIds: options.knownCardIds })
  if (!loaded.ok) return { artWarnings: [loaded.message.message] }
  // English, like every warning a load body carries: the field is a list of
  // sentences with no room for a key, and MCP reads it as it stands.
  const artWarnings = loaded.warnings.map((warning) =>
    apiText('admin.api.art.staleIds', {
      file: artSidecarPath(filePath),
      ids: warning.ids.join(', '),
    }),
  )
  const record: ListArtRecord = artWarnings.length > 0 ? { artWarnings } : {}
  if (loaded.art.size === 0) return record
  const projected = new Map<number, CardArtRef>()
  for (const cardId of options.cardIds) {
    if (cardId === undefined) continue
    const ref = loaded.art.get(cardId)
    if (ref !== undefined) projected.set(cardId, ref)
  }
  if (projected.size === 0) return record
  return { ...record, customArt: cardArtToRecord(projected) }
}

export function handleArtSave(req: Request): Promise<Response> {
  return apiHandler(async () => {
    const target = parseListTarget(req)
    if (isApiMessage(target)) return badRequest(target)

    const read = await readJsonObjectBody(req)
    if (!read.ok) return read.response
    const parsed = parseCardArtSaveBody(read.body)
    if (isSyncMessage(parsed)) return nestedRefusal(parsed)

    const filePath = await resolveListFile(target.listType, target.slug)
    if (!filePath) {
      return apiError(
        apiMessage('admin.api.art.listNotFound', { listType: target.listType, slug: target.slug }),
        404,
      )
    }

    // Named with the path that was checked: the art directory is configurable,
    // so "no such file" without it says nothing about where to put the image.
    if (parsed.art !== null && 'file' in parsed.art) {
      const source = cardArtFilePath(getArtDir(), parsed.art)
      if (!(await Bun.file(source).exists())) {
        return badRequest(apiMessage('admin.api.art.imageMissing', { path: source }))
      }
    }

    // Read-modify-write, refusing on an unreadable sidecar: overwriting it
    // would erase custom art the user still has, for cards this request never
    // mentioned.
    //
    // The card is looked up in the same save: its `&N` could go to another card
    // in between, which would then wear this one's art.
    const written = await saveDraftRetrying(async (files) => {
      // Whatever the id's state: in a file that changed since, even a written
      // number may be another card's.
      if (parsed.contentHash !== undefined) {
        const { contentHash } = parsed
        const version = await validateContentHash(files, filePath, contentHash, target.listType)
        if (!version.valid) return version.response
      }
      const loaded = await loadCardArt(files, filePath)
      if (!loaded.ok) return loaded.message
      const content = await readExisting(files, filePath)
      const state = cardIdState(content, target.listType, parsed.cardId)
      if (state === 'absent') return 'no-card'
      if (state === 'unwritten' && parsed.contentHash === undefined) {
        return unwrittenCardRefusal(parsed.cardId)
      }
      const listNumbered =
        state === 'unwritten' ? await writeCardIds(files, target.listType, filePath) : undefined
      if (parsed.art === null) loaded.art.delete(parsed.cardId)
      else loaded.art.set(parsed.cardId, parsed.art)
      return { listNumbered, sidecar: await saveCardArt(files, filePath, loaded.art) }
    })
    if (written === 'no-card') {
      return badRequest(
        apiMessage('admin.api.art.cardNotInList', {
          listType: target.listType,
          cardId: parsed.cardId,
          slug: target.slug,
        }),
      )
    }
    if (written instanceof Response) return written
    if (!('sidecar' in written)) return nestedRefusal(written)
    // `absent` means there was no sidecar and none was written — committing a
    // path that does not exist would fail the `git add`. A removal is committed
    // (git stages a deletion of a tracked file).
    const { listNumbered, sidecar } = written
    const changed = [
      ...(listNumbered === undefined ? [] : [filePath, hashPath(filePath)]),
      ...(sidecar.action === 'absent' ? [] : [sidecar.path]),
    ]
    const git =
      changed.length === 0
        ? {}
        : await autoCommitAndPush(
            dirForType(target.listType),
            changed,
            `Update custom art for ${workspaceListTypeNoun(target.listType)} ${target.slug}`,
          )

    const response: CardArtSaveResponse = {
      success: true,
      slug: target.slug,
      cardId: parsed.cardId,
      art: parsed.art,
      ...apiMessage(parsed.art === null ? 'admin.api.art.cleared' : 'admin.api.art.set', {
        name: target.slug,
      }),
      ...(listNumbered === undefined ? {} : { listNumbered }),
      ...git,
    }
    return Response.json(response)
  })
}
