import type { ListLineCombine } from '../../list/deck-combine-file'
import { getBaseDir } from '../../config/base-dir'
import type { ListEntryOrigin } from '../../list/list-identity'
import type { Finish, Condition } from '../../card/finish-condition'
import { isCardLanguage, storedLanguage, type CardLanguage } from '../../card/card-language'
import type { ListType } from '../../list/list-type'
import { isListType } from '../../list/list-type'
import { loadAllLists, type ListEntry } from '../../list/list-info'
import {
  loadPhysicalCards,
  buildVirtualState,
  applyVirtualMove,
  applyVirtualRemove,
  commitAllMoves,
  commitAllRemovals,
  type VirtualCard,
} from '../../list/move-commit'
import { listSlug } from '../../list/list-file-name'
import { indexPhysicalCards, moveCardKey, type MovePhysicalCard } from '../../card/card-index-types'
import { refuseUnknownCardNames } from './card-name-check'
import { apiMessage, apiText, type ApiMessage } from '../../api/result'
import { isRecord } from '../../util/json'
import { DEFAULT_LOCALE } from '../../i18n/runtime'
import { tIn } from '../../i18n/t'
import { autoCommitAndPush, refuseLineBreaks, type GitWarningFields } from './save-helpers'
import { badRequest, errorResponse, readJsonObjectBody } from '../../api/http'
import { MAX_EDIT_BODY_SIZE } from '../validation'

// The index vocabulary lives in `src/card/card-index-types.ts` — the index is the
// general shape and this move flow is one of its consumers. Re-exported so the
// admin site keeps its single import path.
export { moveCardKey }
export type { MovePhysicalCard }

/**
 * The one message for a `toSection` aimed at a non-deck destination, shared by
 * the admin endpoints and the MCP `move_selected_cards` schema so the wording never drifts.
 */
export function toSectionDeckOnlyMessage(): ApiMessage {
  return apiMessage('admin.api.move.toSectionDeckOnly')
}

/** True when a move item carries a `toSection` but its destination is not a deck. */
export function isToSectionInvalid(toSection: unknown, toListType: unknown): boolean {
  return toSection !== undefined && toListType !== 'deck'
}

/** The version of its list an item read its card from. */
export type CardVersion = {
  /**
   * The hash of the list file the card's number was read from: the index row's own
   * `contentHash`, or a load's `unnumbered.contentHash`. Needed for a card whose
   * line had no `&N` in the file when it was read, since only that version gives it
   * the number. An item whose hash is not the file's current one is skipped with a
   * warning, as is one without a hash for a line that still has no id. A card the
   * file numbers itself needs none: sending one refuses it after any other edit.
   */
  contentHash?: string
}

/** A single queued move, identified by the source card's session key and a destination list. */
export type MoveCommitItem = {
  cardKey: string
  /**
   * The card's name as the card index reported it. Card ids are reused after a
   * removal, so a key can come to name a different card when a list changed
   * after the index was read; a move whose key now resolves to a card of
   * another name is skipped. A guard against the wrong card, not an identity:
   * another copy of the same name that took the id is still moved.
   */
  name: string
  /** See {@link CardVersion.contentHash}. */
  contentHash?: string
  toListType: ListType
  toSlug: string
  /** Destination deck section (deck destinations only; exact name, created when missing). */
  toSection?: string
  /**
   * Destination printing overrides. Carried so a name-only card resolved to a
   * specific printing (required for collection destinations) lands with that
   * printing, mirroring the CLI's interactive printing resolution.
   */
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  /** Arrival language override; `en` clears the token (a bare line means `en`). */
  language?: CardLanguage
}

export type MoveCommitRequest = { moves: MoveCommitItem[] }

/** The destination printing/attribute overrides a move item may carry. */
type MovePrintingOverride = {
  set?: string
  collectorNumber?: string
  finish?: Finish
  condition?: Condition
  language?: CardLanguage
}

/**
 * Apply a move item's destination overrides onto the virtual card (set codes
 * normalized to lowercase) so a resolved printing is what gets written, leaving
 * unspecified fields untouched. Shared by both commit handlers so the override
 * semantics — including `en` clearing the language token — can never drift.
 */
function applyMoveOverrides(vc: VirtualCard, m: MovePrintingOverride): void {
  if (
    m.set === undefined &&
    m.collectorNumber === undefined &&
    m.finish === undefined &&
    m.condition === undefined &&
    m.language === undefined
  ) {
    return
  }
  vc.card = {
    ...vc.card,
    set: m.set !== undefined ? m.set.toLowerCase() : vc.card.set,
    collectorNumber: m.collectorNumber ?? vc.card.collectorNumber,
    finish: m.finish ?? vc.card.finish,
    condition: m.condition ?? vc.card.condition,
    // `en` clears the token — serializers omit English, a bare line means `en`.
    language: m.language !== undefined ? storedLanguage(m.language) : vc.card.language,
  }
}

/** True when a move item's optional `language` is present but not a known code. */
function isMoveLanguageInvalid(language: unknown): boolean {
  return language !== undefined && (typeof language !== 'string' || !isCardLanguage(language))
}

/** True when an item's optional `contentHash` is present but not a string. */
function isHashInvalid(contentHash: unknown): boolean {
  return contentHash !== undefined && typeof contentHash !== 'string'
}

/**
 * POST /api/move/commit success body.
 *
 * `warnings` carries the read/parse problems hit while rebuilding the card index
 * this commit resolves keys against — the same list `GET /api/card-index`
 * reports. A list that could not be read holds no movable cards, which is
 * indistinguishable from "that card was already moved" unless the failure is
 * named. Always present, possibly empty.
 */
export type MoveCommitResponse = ApiMessage &
  GitWarningFields & {
    success: true
    moved: number
    requested: number
    skipped: number
    warnings: string[]
    /**
     * Stored card names whose `<list>.categories.json` entry this commit pruned:
     * a list lost its last copy of that name, and categories are keyed by name in
     * one list, so the assignment goes with it. Same field, same meaning, as on
     * the save routes. Absent when nothing was pruned.
     */
    prunedCategories?: string[]
    /** Identical deck lines combined on the lists this commit wrote. Absent when none. */
    linesCombined?: ListLineCombine[]
  }

/** Untrusted request body shape, validated before narrowing to {@link MoveCommitRequest}. */
type RawCommitBody = { moves?: unknown }

/** A request item's card: its key in the virtual state, and the card there. */
type ResolvedCard = { internalKey: string; vc: VirtualCard }

/** What a request's items are resolved against. */
type CardResolution = {
  state: ReadonlyMap<string, VirtualCard>
  internalByClient: ReadonlyMap<string, string>
  /** Each list file's content hash as the state was read. */
  hashes: ReadonlyMap<string, string>
  /** A warning per card skipped because its number may name another line by now. */
  unnumbered: Set<string>
}

/**
 * The card `clientKey` resolves to, when it still carries `name` and its number
 * is the file's own or the item names the version it comes from ({@link CardVersion}). A key names
 * a card by its reusable `&N`, so after a list changed it may resolve to a
 * different card; the name is compared exactly against the physical card's
 * (the one `GET /api/card-index` reports). A guard against the wrong card, not
 * an identity: another copy of the same name that took the id still resolves.
 */
function resolveNamedCard(
  { state, internalByClient, hashes, unnumbered }: CardResolution,
  clientKey: string,
  { name, contentHash }: Pick<MoveCommitItem, 'name' | 'contentHash'>,
): ResolvedCard | undefined {
  const internalKey = internalByClient.get(clientKey)
  if (internalKey === undefined) return undefined
  const vc = state.get(internalKey)
  if (vc === undefined || vc.card.name !== name) return undefined
  const { ref, filePath } = vc.card.listEntry
  const outdated =
    contentHash === undefined
      ? vc.card.unwrittenIn !== undefined
      : contentHash !== hashes.get(filePath)
  if (outdated) {
    unnumbered.add(
      apiText('admin.api.move.cardNotNumbered', {
        name,
        list: apiText('domain.change.listRef', { type: ref.type, name: ref.name }),
      }),
    )
    return undefined
  }
  return { internalKey, vc }
}

/**
 * POST /api/move/commit — apply a batch of queued moves atomically.
 *
 * The virtual move state is rebuilt fresh from disk (so the same key scheme
 * resolves to the current files), each requested move is applied to it, and the
 * shared {@link commitAllMoves} performs the atomic LOAD→APPLY→WRITE→CHANGELOG
 * pass. Moves whose card or destination can no longer be resolved (e.g. the file
 * changed since the page loaded), or whose key now names a card of another name,
 * are skipped and reported.
 */
export async function handleMoveCommit(req: Request): Promise<Response> {
  try {
    const parsedBody = await readJsonObjectBody(req, MAX_EDIT_BODY_SIZE)
    if (!parsedBody.ok) return parsedBody.response
    const raw = parsedBody.body as unknown as RawCommitBody
    if (!Array.isArray(raw.moves)) {
      return badRequest(apiMessage('admin.api.move.movesRequired'))
    }
    for (const m of raw.moves as unknown[]) {
      if (!isRecord(m)) return badRequest(apiMessage('admin.api.move.invalidMove'))
      const item = m
      if (
        typeof item.cardKey !== 'string' ||
        typeof item.name !== 'string' ||
        isHashInvalid(item.contentHash) ||
        typeof item.toListType !== 'string' ||
        !isListType(item.toListType) ||
        typeof item.toSlug !== 'string' ||
        (item.toSection !== undefined &&
          (typeof item.toSection !== 'string' || item.toSection.trim() === '')) ||
        isMoveLanguageInvalid(item.language)
      ) {
        return badRequest(apiMessage('admin.api.move.invalidMove'))
      }
      if (isToSectionInvalid(item.toSection, item.toListType)) {
        return badRequest(toSectionDeckOnlyMessage())
      }
    }
    const body = raw as MoveCommitRequest
    const lineBreakError = refuseLineBreaks({ moves: body.moves })
    if (lineBreakError) return lineBreakError

    const lists = await loadAllLists()
    const { cards: physical, warnings, hashes } = await loadPhysicalCards(lists)
    const state = buildVirtualState(physical)
    const slugByPath = new Map(lists.map((l) => [l.filePath, listSlug(l.filePath)]))

    // Reconstruct the same client-facing keys the load endpoint produced, mapping each
    // back to the internal `PhysicalCard.key` that the virtual state is keyed on.
    const internalByClient = indexPhysicalCards(physical, slugByPath)
    const resolution: CardResolution = {
      state,
      internalByClient,
      hashes,
      unnumbered: new Set(),
    }

    const findDest = (type: ListType, slug: string): ListEntry | undefined =>
      lists.find((l) => l.ref.type === type && slugByPath.get(l.filePath) === slug)

    for (const m of body.moves) {
      const resolved = resolveNamedCard(resolution, m.cardKey, m)
      const dest = findDest(m.toListType, m.toSlug)
      if (!resolved || !dest) {
        continue
      }
      applyMoveOverrides(resolved.vc, m)
      applyVirtualMove(state, resolved.internalKey, dest, { section: m.toSection })
    }

    const { moved, writtenFiles, prunedCategories, linesCombined, leftApart } =
      await commitAllMoves(state)

    // Auto-commit the written files (markdown, hashes, changelogs) when git is enabled,
    // matching the editor save endpoints. The whole repo lives under the base dir, so a
    // cross-list move is committed in one pass from there. Guarded on `moved` so a no-op
    // batch never produces a "Move 0 cards" message or an empty commit.
    //
    // The count phrase comes from the catalog rendered in DEFAULT_LOCALE, not the
    // active one: a commit message is git data, English by contract, and
    // routing it through `domain.count.cards` keeps one plural table for the whole repo.
    const git =
      moved > 0
        ? await autoCommitAndPush(
            getBaseDir(),
            writtenFiles,
            `Move ${tIn(DEFAULT_LOCALE, 'domain.count.cards', { count: moved })}`,
          )
        : {}

    const responseBody: MoveCommitResponse = {
      success: true,
      moved,
      requested: body.moves.length,
      skipped: body.moves.length - moved,
      warnings: [...warnings, ...resolution.unnumbered, ...leftApart.map(({ message }) => message)],
      ...(prunedCategories.length > 0 ? { prunedCategories } : {}),
      ...(linesCombined.length > 0 ? { linesCombined } : {}),
      ...apiMessage('admin.api.move.moved', { count: moved }),
      ...git,
    }
    return Response.json(responseBody)
  } catch (error) {
    return errorResponse(error)
  }
}

/**
 * One card to remove, addressed by list + identity. `cardId`/`copyIndex` mirror the
 * physical-card key scheme: deck copies are distinguished by `copyIndex` (0..qty-1),
 * while collection/wanted entries use their `cardId` with `copyIndex` 0.
 */
export type RemoveCommitItem = ListEntryOrigin &
  CardVersion & {
    name: string
    cardId?: number
    copyIndex?: number
  }

export type RemoveCommitRequest = {
  removes: RemoveCommitItem[]
  /**
   * Refuse the request when an item names a card the local Scryfall cache does
   * not know. Off by default; names already present in the affected lists are
   * accepted regardless, so a custom or unreleased card stays removable.
   */
  validateCardNames?: boolean
}

/** POST /api/remove/commit success body. See {@link MoveCommitResponse.warnings}. */
export type RemoveCommitResponse = ApiMessage &
  GitWarningFields & {
    success: true
    removed: number
    requested: number
    skipped: number
    warnings: string[]
    /**
     * Stored card names whose `<list>.categories.json` entry this commit pruned:
     * a list lost its last copy of that name, and categories are keyed by name in
     * one list, so the assignment goes with it. Same field, same meaning, as on
     * the save routes. Absent when nothing was pruned.
     */
    prunedCategories?: string[]
    /** Identical deck lines combined on the lists this commit wrote. Absent when none. */
    linesCombined?: ListLineCombine[]
  }

/** Untrusted request body shape, validated before narrowing to {@link RemoveCommitRequest}. */
type RawRemoveBody = { removes?: unknown; validateCardNames?: unknown }

/**
 * POST /api/remove/commit — remove a batch of cards across lists atomically.
 *
 * Backs the cross-list "Remove all selected" multi-select action. The virtual
 * state is rebuilt fresh from disk, each requested card is resolved back to its
 * physical key and marked for removal, and {@link commitAllRemovals} performs the
 * atomic LOAD→APPLY→WRITE→CHANGELOG pass. Cards that can no longer be resolved
 * (e.g. the file changed since the page loaded), or whose `cardId` now belongs
 * to a card of another name, are skipped and reported.
 */
export async function handleRemoveCommit(req: Request): Promise<Response> {
  try {
    const parsedBody = await readJsonObjectBody(req, MAX_EDIT_BODY_SIZE)
    if (!parsedBody.ok) return parsedBody.response
    const raw = parsedBody.body as unknown as RawRemoveBody
    if (!Array.isArray(raw.removes)) {
      return badRequest(apiMessage('admin.api.move.removesRequired'))
    }
    for (const r of raw.removes as unknown[]) {
      if (!isRecord(r)) return badRequest(apiMessage('admin.api.move.invalidRemove'))
      const item = r
      if (
        typeof item.listType !== 'string' ||
        !isListType(item.listType) ||
        typeof item.listSlug !== 'string' ||
        typeof item.name !== 'string' ||
        isHashInvalid(item.contentHash) ||
        (item.cardId !== undefined && typeof item.cardId !== 'number') ||
        (item.copyIndex !== undefined && typeof item.copyIndex !== 'number')
      ) {
        return badRequest(apiMessage('admin.api.move.invalidRemove'))
      }
    }
    const body = raw as RemoveCommitRequest

    const lists = await loadAllLists()
    const { cards: physical, warnings, hashes } = await loadPhysicalCards(lists)
    const nameError = await refuseUnknownCardNames(
      raw.validateCardNames,
      body.removes.map((r) => r.name),
      () => physical.map((pc) => pc.name),
    )
    if (nameError) return nameError
    const state = buildVirtualState(physical)
    const slugByPath = new Map(lists.map((l) => [l.filePath, listSlug(l.filePath)]))

    // Reconstruct the same physical-card keys the load endpoint produced.
    const internalByClient = indexPhysicalCards(physical, slugByPath)
    const resolution: CardResolution = {
      state,
      internalByClient,
      hashes,
      unnumbered: new Set(),
    }

    for (const r of body.removes) {
      const clientKey = moveCardKey(r.listType, r.listSlug, r.cardId, r.name, r.copyIndex)
      const resolved = resolveNamedCard(resolution, clientKey, r)
      if (resolved) applyVirtualRemove(state, resolved.internalKey)
    }

    const { removed, writtenFiles, prunedCategories, linesCombined, leftApart } =
      await commitAllRemovals(state)

    const git =
      removed > 0
        ? await autoCommitAndPush(
            getBaseDir(),
            writtenFiles,
            `Remove ${tIn(DEFAULT_LOCALE, 'domain.count.cards', { count: removed })}`,
          )
        : {}

    const responseBody: RemoveCommitResponse = {
      success: true,
      removed,
      requested: body.removes.length,
      skipped: body.removes.length - removed,
      warnings: [...warnings, ...resolution.unnumbered, ...leftApart.map(({ message }) => message)],
      ...(prunedCategories.length > 0 ? { prunedCategories } : {}),
      ...(linesCombined.length > 0 ? { linesCombined } : {}),
      ...apiMessage('admin.api.move.removed', { count: removed }),
      ...git,
    }
    return Response.json(responseBody)
  } catch (error) {
    return errorResponse(error)
  }
}

/**
 * One selected card to move, addressed by source list + identity (mirroring
 * {@link RemoveCommitItem}) plus a destination list (by type + slug, matching
 * {@link MoveCommitItem}) and an optional resolved printing. Used by the
 * cross-list "Move all selected" navbar action, which moves each selected card
 * from its own list into one destination.
 */
export type SelectedMoveItem = ListEntryOrigin &
  CardVersion & {
    name: string
    cardId?: number
    copyIndex?: number
    toListType: ListType
    toSlug: string
    /** Destination deck section (deck destinations only; exact name, created when missing). */
    toSection?: string
    set?: string
    collectorNumber?: string
    finish?: Finish
    condition?: Condition
    /** Arrival language override; `en` clears the token (a bare line means `en`). */
    language?: CardLanguage
  }

export type SelectedMoveRequest = {
  moves: SelectedMoveItem[]
  /** See {@link RemoveCommitRequest.validateCardNames}. */
  validateCardNames?: boolean
}

/** POST /api/move/selected success body — the same shape as {@link MoveCommitResponse}. */
export type SelectedMoveResponse = MoveCommitResponse

type RawSelectedMoveBody = { moves?: unknown; validateCardNames?: unknown }

/**
 * POST /api/move/selected — move a batch of selected cards across lists atomically.
 *
 * Backs the cross-list "Move all selected" multi-select action. Each item is
 * resolved back to its physical key (same scheme as the load endpoint) and its
 * destination by type + slug, optional printing overrides are applied, and the
 * shared {@link commitAllMoves} performs the atomic LOAD→APPLY→WRITE→CHANGELOG pass.
 * Cards or destinations that can no longer be resolved, and cards whose `cardId`
 * now belongs to a card of another name, are skipped and reported.
 */
export async function handleSelectedMove(req: Request): Promise<Response> {
  try {
    const parsedBody = await readJsonObjectBody(req, MAX_EDIT_BODY_SIZE)
    if (!parsedBody.ok) return parsedBody.response
    const raw = parsedBody.body as unknown as RawSelectedMoveBody
    if (!Array.isArray(raw.moves)) {
      return badRequest(apiMessage('admin.api.move.movesRequired'))
    }
    for (const m of raw.moves as unknown[]) {
      if (!isRecord(m)) return badRequest(apiMessage('admin.api.move.invalidMove'))
      const item = m
      if (
        typeof item.listType !== 'string' ||
        !isListType(item.listType) ||
        typeof item.listSlug !== 'string' ||
        typeof item.name !== 'string' ||
        isHashInvalid(item.contentHash) ||
        typeof item.toListType !== 'string' ||
        !isListType(item.toListType) ||
        typeof item.toSlug !== 'string' ||
        (item.toSection !== undefined &&
          (typeof item.toSection !== 'string' || item.toSection.trim() === '')) ||
        (item.cardId !== undefined && typeof item.cardId !== 'number') ||
        (item.copyIndex !== undefined && typeof item.copyIndex !== 'number') ||
        isMoveLanguageInvalid(item.language)
      ) {
        return badRequest(apiMessage('admin.api.move.invalidMove'))
      }
      if (isToSectionInvalid(item.toSection, item.toListType)) {
        return badRequest(toSectionDeckOnlyMessage())
      }
    }
    const body = raw as SelectedMoveRequest
    const lineBreakError = refuseLineBreaks({ moves: body.moves })
    if (lineBreakError) return lineBreakError

    const lists = await loadAllLists()
    const { cards: physical, warnings, hashes } = await loadPhysicalCards(lists)
    const nameError = await refuseUnknownCardNames(
      raw.validateCardNames,
      body.moves.map((m) => m.name),
      () => physical.map((pc) => pc.name),
    )
    if (nameError) return nameError
    const state = buildVirtualState(physical)
    const slugByPath = new Map(lists.map((l) => [l.filePath, listSlug(l.filePath)]))

    const internalByClient = indexPhysicalCards(physical, slugByPath)
    const resolution: CardResolution = {
      state,
      internalByClient,
      hashes,
      unnumbered: new Set(),
    }

    const findDest = (type: ListType, slug: string): ListEntry | undefined =>
      lists.find((l) => l.ref.type === type && slugByPath.get(l.filePath) === slug)

    for (const m of body.moves) {
      const resolved = resolveNamedCard(
        resolution,
        moveCardKey(m.listType, m.listSlug, m.cardId, m.name, m.copyIndex),
        m,
      )
      const dest = findDest(m.toListType, m.toSlug)
      if (!resolved || !dest) {
        continue
      }
      // Don't move a card onto the list it already lives in.
      if (resolved.vc.currentList.filePath === dest.filePath) {
        continue
      }
      applyMoveOverrides(resolved.vc, m)
      applyVirtualMove(state, resolved.internalKey, dest, { section: m.toSection })
    }

    const { moved, writtenFiles, prunedCategories, linesCombined, leftApart } =
      await commitAllMoves(state)

    const git =
      moved > 0
        ? await autoCommitAndPush(
            getBaseDir(),
            writtenFiles,
            `Move ${tIn(DEFAULT_LOCALE, 'domain.count.cards', { count: moved })}`,
          )
        : {}

    const responseBody: SelectedMoveResponse = {
      success: true,
      moved,
      requested: body.moves.length,
      skipped: body.moves.length - moved,
      warnings: [...warnings, ...resolution.unnumbered, ...leftApart.map(({ message }) => message)],
      ...(prunedCategories.length > 0 ? { prunedCategories } : {}),
      ...(linesCombined.length > 0 ? { linesCombined } : {}),
      ...apiMessage('admin.api.move.moved', { count: moved }),
      ...git,
    }
    return Response.json(responseBody)
  } catch (error) {
    return errorResponse(error)
  }
}
