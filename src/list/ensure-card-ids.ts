/**
 * The `&N` backfill: every card line in every list file carries a stable id, so
 * the sites, editors, and sidecars can key per-card data on something the file
 * itself holds. Ids are allocated from the file's own reuse pool, never
 * renumbered, and only ever added.
 *
 * The numbering itself is `numbered-lines.ts`, which a reader that must not
 * write applies in memory. It makes two rewrites, and no other reader does:
 *
 * - a line with **no** `&N` (or a duplicate of one already used) is stamped;
 * - a flat-list line with a **quantity** is expanded into one line per copy —
 *   a collection and a wanted list hold one line per physical card, so a pasted
 *   `- 3 Sol Ring (LEA:270)` is read as three cards and written as three lines.
 *
 * A plain parse yields the copies it read and says so with an advisory, and the
 * file catches up here, in `cleanup`, or on its next save.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { isRitualClean, writeListFile } from '../changes/content-hash'
import { isDeckFile } from '../importers/text-file'
import { getErrorMessage, hasErrorCode } from '../util/errors'
import { t } from '../i18n/t'
import { getCollectionsDir, getDecksDir, getWantedDir } from '../config/ritual-config'
import { isListMarkdownFile } from './list-file-name'
import { ensureIds, type EnsureIdsResult } from './numbered-lines'
import { saveDraft } from '../save/draft'
import { readExisting } from '../save/files'

export function ensureDeckIdsInContent(content: string): EnsureIdsResult {
  return ensureIds(content, 'deck')
}

export function ensureCollectionIdsInContent(content: string): EnsureIdsResult {
  return ensureIds(content, 'collection')
}

export function ensureWantedIdsInContent(content: string): EnsureIdsResult {
  return ensureIds(content, 'wanted')
}

async function ensureIdsInDir(
  dir: string,
  ensureFn: (content: string) => EnsureIdsResult,
  fileFilter: (filename: string) => boolean,
): Promise<void> {
  let files: string[]
  try {
    files = await fs.readdir(dir)
  } catch (err) {
    // A missing directory is normal — the user may not have set up decks/collections/wanted.
    // Other errors (permission denied, I/O) are real and worth surfacing so files don't go un-IDed.
    if (hasErrorCode(err, 'ENOENT')) return
    console.warn(t('domain.list.idBackfill.readFailed', { path: dir, error: getErrorMessage(err) }))
    return
  }
  for (const filename of files.filter(fileFilter)) {
    const filePath = path.join(dir, filename)
    let content: string
    try {
      content = await fs.readFile(filePath, 'utf-8')
    } catch (err) {
      console.warn(
        t('domain.list.idBackfill.readFailed', { path: filePath, error: getErrorMessage(err) }),
      )
      continue
    }
    if (ensureFn(content).added === 0) continue
    await saveDraft(async (files) => {
      const current = await readExisting(files, filePath)
      // The pre-backfill content is what the sidecar has to match: only then
      // are the ID additions Ritual's own write and safe to stamp. Otherwise
      // the file holds an unrecorded hand edit — leave the sidecar stale or
      // absent so detect-changes still records the edit's changelog.
      await writeListFile(
        files,
        filePath,
        ensureFn(current).content,
        await isRitualClean(files, filePath, current),
      )
    })
  }
}

/**
 * Backfills missing `&N` card IDs across every deck/collection/wanted markdown so
 * downstream consumers (build-site, trade page, admin editors) can rely on every
 * card line having a stable ID without per-load backfill.
 */
export async function ensureCardIdsForAllLists(): Promise<void> {
  await ensureIdsInDir(getDecksDir(), ensureDeckIdsInContent, isDeckFile)
  await ensureIdsInDir(getCollectionsDir(), ensureCollectionIdsInContent, isListMarkdownFile)
  await ensureIdsInDir(getWantedDir(), ensureWantedIdsInContent, isListMarkdownFile)
}
