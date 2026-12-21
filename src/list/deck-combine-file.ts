import type { WornArt } from '../changes/deck-changes'
import { writeFileAtomic } from '../util/atomic-write'
import type { ListInfo } from './list-identity'
import { listInfoOf, type ListEntry } from './list-info'
import path from 'node:path'
import { appendChangelog } from '../changes/changelog-writer'
import { computeHash, hashPath, isRitualClean, saveHash } from '../changes/content-hash'
import {
  combineIdenticalDeckLines,
  deckCombineEvents,
  deckCombineRenumbers,
  lineCombines,
  linesCombinedMessage,
  type LineCombine,
} from '../changes/deck-combine'
import { nestSync, syncMessage, type SyncMessage } from '../sync/message'
import { loadCardArt } from './card-art'
import { parseDeckText } from '../importers/text-file'
import { listDefaultLabelsInLines } from './flat-list-front-matter'
import { foldDeckLinesInContent, refusedLabelIds } from './line-mutate'
import { reconcileListRefs } from './list-refs'

/** What {@link combineDeckFile} did. */
export type DeckFileCombine = {
  /** The lines it folded, in file order; empty when the deck held no identical lines. */
  linesCombined: LineCombine[]
  /** Every file it wrote, for a caller staging them. */
  writtenFiles: string[]
  /** What was combined, or why identical lines were left apart; absent when there is nothing to say. */
  notice?: SyncMessage
}

const NOTHING: DeckFileCombine = Object.freeze({ linesCombined: [], writtenFiles: [] })

/** How {@link combineDeckFile} records what it combines. */
export type DeckFileCombineOptions = {
  /**
   * Whether the caller has just logged its own changes: the combine then joins
   * that changelog entry instead of opening one of its own.
   */
  joinLastEntry: boolean
}

/**
 * Combine the identical lines of the deck at `filePath`, right after a caller
 * wrote it: the step every path that writes a deck in place ends with, so the
 * file never keeps two lines of the same card. The folded lines are edited in
 * place, the combine is logged, and the list's art and cover follow the ids.
 *
 * Runs on the file rather than on the caller's model because only the sidecars
 * as they now stand can say which lines wear the same art. When the art cannot
 * be read, identical lines are left apart and `notice` says so.
 *
 * Does nothing to a file Ritual did not write last. The caller left it alone (a
 * change to a sidecar only), and writing it here would hide a hand edit from
 * `detect-changes`.
 */
export async function combineDeckFile(
  filePath: string,
  { joinLastEntry }: DeckFileCombineOptions,
): Promise<DeckFileCombine> {
  const content = await Bun.file(filePath).text()
  const { deck } = parseDeckText(content, path.basename(filePath, '.md'))
  const listLabels = listDefaultLabelsInLines('deck', content.split('\n'))
  // A line whose labels token is refused reads as if it had none: it is never
  // the same card as another, which `unknown` art says too.
  const refused = [...refusedLabelIds(content)].map((id): [number, WornArt] => [id, 'unknown'])
  // Asked without art first: almost every deck has nothing to combine, and then
  // neither the sidecar nor the hash is worth reading.
  const candidates = combineIdenticalDeckLines(deck, { listLabels, art: new Map(refused) })
  if (candidates.combines.length === 0) return NOTHING
  if (!(await isRitualClean(filePath, content))) return NOTHING

  const art = await loadCardArt(filePath)
  if (!art.ok) {
    const notice = syncMessage('domain.list.linesNotCombined', { reason: nestSync(art.message) })
    return { ...NOTHING, notice }
  }
  const { combines } = combineIdenticalDeckLines(deck, {
    listLabels,
    art: new Map<number, WornArt>([...art.art, ...refused]),
  })
  if (combines.length === 0) return NOTHING

  // Hash last: until the combine is logged, a run cut short leaves a file
  // `detect-changes` still sees as changed.
  const combined = foldDeckLinesInContent(content, combines)
  await writeFileAtomic(filePath, combined)
  const changelog = await appendChangelog(filePath, deck.name, deckCombineEvents(combines), {
    continueSession: joinLastEntry,
  })
  await saveHash(filePath, computeHash(combined))
  const refs = await reconcileListRefs(filePath, { renumbered: deckCombineRenumbers(combines) })
  const linesCombined = lineCombines(combines)
  return {
    linesCombined,
    writtenFiles: [...new Set([filePath, hashPath(filePath), changelog, ...refs.writtenFiles])],
    notice: linesCombinedMessage(linesCombined),
  }
}

/** A combined line with the list it is in, for a write that touched several. */
export type ListLineCombine = ListInfo & LineCombine

/** What {@link combineWrittenDecks} did across a write's lists. */
export type WrittenDecksCombine = {
  linesCombined: ListLineCombine[]
  writtenFiles: string[]
  /** One sentence per deck whose identical lines stayed apart, and why. */
  leftApart: SyncMessage[]
}

/**
 * {@link combineDeckFile} over every deck a multi-list write touched. `logged`
 * holds the files that write appended a changelog entry to.
 */
export async function combineWrittenDecks(
  lists: Iterable<ListEntry>,
  logged: ReadonlySet<string>,
): Promise<WrittenDecksCombine> {
  const all: WrittenDecksCombine = { linesCombined: [], writtenFiles: [], leftApart: [] }
  for (const entry of lists) {
    if (entry.ref.type !== 'deck') continue
    const combine = await combineDeckFile(entry.filePath, {
      joinLastEntry: logged.has(entry.filePath),
    })
    const list = listInfoOf(entry)
    all.linesCombined.push(...combine.linesCombined.map((line) => ({ ...list, ...line })))
    all.writtenFiles.push(...combine.writtenFiles)
    if (combine.notice !== undefined && combine.linesCombined.length === 0) {
      all.leftApart.push(combine.notice)
    }
  }
  return all
}
