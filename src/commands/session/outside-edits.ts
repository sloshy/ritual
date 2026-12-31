import { appendChangelog } from '../../changes/changelog-writer'
import { isRitualClean, writeFileWithHash } from '../../changes/content-hash'
import { reconcileCardArt } from '../../list/card-art'
import { diffListText, foreignCardIds } from '../../list/list-text-diff'
import type { ListFiles } from '../../save/files'
import type { UnifiedListRef } from './edit-lists'

/**
 * Put a list back as its session last saw it, taking out what something else did
 * to it since, so that the session's save applies to the version it was made for.
 *
 * The taking out is recorded like any other change when the edits were: a history
 * that shows cards arriving must show them leaving. Edits Ritual has not recorded
 * (the file does not match its `.sha256`) were never in the history.
 */
export async function stageOutsideEditsReverted(
  files: ListFiles,
  ref: UnifiedListRef,
  sessionText: string | null,
): Promise<void> {
  const onDisk = await files.read(ref.file)
  if (onDisk === null) return
  const recorded = await isRitualClean(files, ref.file, onDisk)
  // The ids are free again, and the session may have given them to other cards.
  const removed = foreignIds(ref, sessionText, onDisk)
  await reconcileCardArt(files, ref.file, { removed })
  if (recorded) {
    const changes = diffListText(ref.type, { old: onDisk, current: sessionText })
    await appendChangelog(files, ref.file, ref.name, changes)
  }
  if (sessionText !== null) await writeFileWithHash(files, ref.file, sessionText)
}

function foreignIds(ref: UnifiedListRef, sessionText: string | null, onDisk: string): number[] {
  try {
    return foreignCardIds(ref.type, { old: sessionText, current: onDisk })
  } catch {
    // An edit that broke the front matter leaves no lines to read, and must not
    // keep the user from replacing it.
    return []
  }
}
