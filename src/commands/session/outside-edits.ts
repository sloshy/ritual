import { LIST_SIDECAR_KINDS, listSidecarPath, type ListSidecarKind } from '../../list/list-sidecars'
import { workspaceRelative } from '../../config/base-dir'
import { t } from '../../i18n/t'
import type { ListFiles, ReadFiles } from '../../save/files'

/** The files a session's save works on; the primer is none of them. */
const SAVED_KINDS = LIST_SIDECAR_KINDS.filter((kind) => kind !== 'primer')

/** A list and the files beside it, as they were when its session last read or wrote them. */
export type ListSnapshot = {
  /** The list file; `null` when there was none. */
  text: string | null
  /** The same for each file beside it; one that could not be read is left out. */
  sidecars: ReadonlyMap<ListSidecarKind, string | null>
}

/** What a list that has no files yet looks like. */
export const NO_FILES: ListSnapshot = {
  text: null,
  sidecars: new Map(SAVED_KINDS.map((kind) => [kind, null])),
}

export async function snapshotList(files: ReadFiles, file: string): Promise<ListSnapshot> {
  const sidecars = new Map<ListSidecarKind, string | null>()
  const text = await files.read(file)
  for (const kind of SAVED_KINDS) {
    try {
      sidecars.set(kind, await files.read(listSidecarPath[kind](file)))
    } catch {
      // Opening a list does not need all of them; restoreList says what it misses.
    }
  }
  return { text, sidecars }
}

export function sameSnapshot(a: ListSnapshot, b: ListSnapshot): boolean {
  return (
    a.text === b.text &&
    SAVED_KINDS.every(
      (kind) =>
        a.sidecars.has(kind) === b.sidecars.has(kind) &&
        a.sidecars.get(kind) === b.sidecars.get(kind),
    )
  )
}

/** Every file {@link restoreList} may replace. */
export function restoredPaths(file: string): string[] {
  return [file, ...SAVED_KINDS.map((kind) => listSidecarPath[kind](file))]
}

/**
 * Put a list back as its session last saw it, history included, so that the
 * session's save applies to the version it was made for. Taking the other
 * version's changes out one by one instead could not be complete: some leave no
 * event, and its cards may have taken over an `&N` that art is filed under.
 */
export async function restoreList(
  files: ListFiles,
  file: string,
  snapshot: ListSnapshot,
): Promise<void> {
  const restore = async (target: string, content: string | null): Promise<void> => {
    if ((await files.read(target)) === content) return
    await (content === null ? files.remove(target) : files.write(target, content))
  }
  await restore(file, snapshot.text)
  for (const kind of SAVED_KINDS) {
    const sidecar = listSidecarPath[kind](file)
    const content = snapshot.sidecars.get(kind)
    // Left as it is, the other version's art could end up on this one's cards.
    if (content === undefined) {
      throw new Error(t('cli.edit.sidecarNotRead', { file: workspaceRelative(sidecar) }))
    }
    await restore(sidecar, content)
  }
}
