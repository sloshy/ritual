import type { ChangeEvent, MoveToChange } from '../changes/change-event'
import type { LandingArt, WornArt } from '../changes/deck-changes'
import { createCardArtCache } from './card-art'
import { loadAllLists } from './list-info'
import type { ReadFiles } from '../save/files'

/** The source line a moved copy left, as a key: its list and its `&N` there. */
function sourceKey(change: Pick<MoveToChange, 'from' | 'sourceCardId'>): string {
  return JSON.stringify([change.from.type, change.from.name, change.sourceCardId ?? null])
}

/**
 * The custom art a batch of changes lands by on the list at `filePath`: its own
 * sidecar for the lines, and each move's source list for the copies arriving.
 * Read before anything is written. A source that cannot be found is the move
 * engine's to refuse, so it reads as no art here.
 */
export async function loadLandingArt(
  files: ReadFiles,
  filePath: string,
  changes: readonly ChangeEvent[],
): Promise<LandingArt> {
  const cache = createCardArtCache(files)
  const own = await cache.load(filePath)
  // Read through the cache once, so an unreadable sidecar is known up front.
  const unreadable = (await cache.worn(filePath, undefined)) === 'unknown'
  const arriving = new Map<string, WornArt>()
  const moves = changes.filter((change) => change.action === 'move-to')
  if (moves.length > 0) {
    const lists = await loadAllLists()
    for (const move of moves) {
      const source = lists.find(
        ({ ref }) => ref.type === move.from.type && ref.name === move.from.name,
      )
      if (source === undefined) continue
      arriving.set(sourceKey(move), await cache.worn(source.filePath, move.sourceCardId))
    }
  }
  return {
    onLine: (cardId) => (unreadable ? 'unknown' : own.get(cardId)),
    onArrival: (change) =>
      change.action === 'move-to' ? arriving.get(sourceKey(change)) : undefined,
  }
}
