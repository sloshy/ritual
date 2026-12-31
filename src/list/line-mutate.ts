/**
 * Line-preserving apply path for the one-shot card commands (`set-card`,
 * `remove-card`, `note`). Unlike the whole-file apply (list-mutate.ts),
 * which re-parses and re-serializes the whole file — deleting any content the
 * parser does not model — this module rewrites, moves, or removes only the
 * targeted entry's line, leaving every other byte of the file untouched. Prose,
 * comments, unusual headings, and malformed lines all survive a one-shot edit.
 *
 * Matching mirrors note-edit's original rule: by `cardId` when the target has
 * one (the backfill guarantees it for these commands), otherwise exact name
 * plus set/collector-number narrowing. Position counting is intentionally
 * avoided — the parsers skip lines they cannot read, so positions can desync.
 *
 * No content-hash conflict check is performed (CLI-only path; the admin save
 * routes own optimistic concurrency). The write refreshes the `.sha256`
 * sidecar: this path records its changelog in the same call, which is exactly
 * what a current sidecar asserts. Mixing a one-shot edit with uncommitted hand
 * edits in one detect-changes range remains the documented sidecar
 * limitation, unchanged from the whole-file path this replaces.
 */

import { normalizedTags } from '../card/card-tags'
import type { Card } from '../card/card'
import { mergesOntoCard, NO_LANDING_ART, type LandingArt } from '../changes/deck-changes'
import { loadLandingArt } from './landing-art'
import type { DeckLineCombine } from '../changes/deck-combine'
import path from 'node:path'
import {
  checkLabelsForListType,
  formatLabelOverride,
  normalizedOverride,
  supportsAnyLabels,
  unsupportedLabelsFor,
  unsupportedLabelsMessage,
  type CardLabel,
  type LabelOverride,
  type SignedCardLabel,
} from '../card/card-labels'
import { listDefaultLabelsInLines } from './flat-list-front-matter'
import { readCardLine, type ReadCardLine } from '../card/card-line-read'
import { withCardTag, withoutCardTag, type CardTag } from '../card/card-tags'
import type { LineTokens } from '../card/card-line-grammar'
import { storedLanguage, type CardLanguage } from '../card/card-language'
import { canonicalCardLine } from './deck-text'
import { parseHeading } from './section-format'
import {
  COMMANDER_SECTION,
  isCommanderSection,
  isDefaultAddSection,
  resolveSectionName,
} from './deck-format'
import { DEFAULT_SECTION } from './deck'
import { hashPath, writeFileWithHash } from '../changes/content-hash'
import { commitCategoryChanges } from './card-categories-sidecar'
import { reconcileListRefs } from './list-refs'
import { findMatchKey } from '../card/find-search'
import { endsInsideOpenFence, frontMatterBodyStart, markFencedLines } from './markdown-fence'
import { appendChangelog } from '../changes/changelog-writer'
import { allocateNextIdFromContent } from '../card/card-id'
import {
  createAddChange,
  createSetCommanderChange,
  printingOptionsFrom,
} from '../changes/change-event'
import { applyConditionUpdate, type Finish } from '../card/finish-condition'
import { canSetFinish } from '../card/card-printing'
import { noteOrUndefined } from '../card/note-helpers'
import { ExitCode, CardCommandError, localizedCommandError } from '../util/errors'
import type { ListType } from './list-type'
import type { CardMutationChange } from './list-mutate'
import type { EntryRef } from './entry-ref'
import { loadDefaultCategories } from '../config/ritual-config'
import { headingName, sectionHeading } from './heading'
import { nestSync, syncMessage, SyncMessageError } from '../sync/message'
import { FLAG } from '../util/cli-tokens'
import { readExisting, type ListFiles, type ReadFiles } from '../save/files'

export type TargetedMutateResult = {
  /**
   * Absolute paths the mutation wrote: the list file, its hash sidecar, the
   * changelog, — when the edit deleted a card line that had custom art — the
   * list's `.art.json` sidecar, and — when the batch carried a category event —
   * the list's `.categories.json` sidecar and its `.sha256`. This path passes no
   * `knownCardNames`, so it never prunes.
   */
  writtenFiles: string[]
  /**
   * The deck section a `set-section` in the batch landed the card in — the
   * deck's own heading (`Sideboard` for a requested `sideboard`) — on a dry run
   * too. Absent when the batch moved nothing between sections.
   */
  section?: string
}

/**
 * Apply a batch of change events to the single entry `target` resolves to,
 * editing only that entry's line, then append one changelog block for the
 * batch. Changes apply in order, so a `set-printing` followed by a
 * `set-section` rewrites the line and then moves the rewritten line.
 *
 * A dry run is the same call over `previewDraft`: some refusals (a foil finish on
 * a line that names no printing) are raised by the apply itself, and a preview
 * that skipped it would report an edit the real run rejects.
 */
export async function applyTargetedChanges(
  files: ListFiles,
  type: ListType,
  filePath: string,
  target: EntryRef,
  changes: CardMutationChange[],
): Promise<TargetedMutateResult> {
  const content = await readExisting(files, filePath)
  // When the target arrived without a cardId, adopt the line's `&N` up front so
  // the changelog names the same id the file line carries.
  const lines = content.split('\n')
  const resolved: EntryRef = { ...target }
  if (resolved.cardId === undefined) {
    const idx = findTargetLineIndex(lines, type, resolved)
    if (idx !== -1) resolved.cardId = lineCardIdAt(lines, idx, type)
  }
  const stamped = changes.map((change) => {
    const withId =
      'cardId' in change && change.cardId === undefined && resolved.cardId !== undefined
        ? { ...change, cardId: resolved.cardId }
        : change
    // A `set-section` records the section the card lands in, not the spelling
    // it was asked for — as a deck add's event does — so the changelog names
    // the deck's own heading (`Sideboard` for a requested `sideboard`, the
    // leading bucket's `Main` for a requested `Deck`).
    if (withId.action !== 'set-section' || type !== 'deck') return withId
    const section = resolveDeckSection(lines, headingName(withId.section))
    return { ...withId, section: section.kind === 'leading' ? DEFAULT_SECTION : section.name }
  })
  const newContent = applyTargetedChangesToContent(content, type, resolved, stamped)
  const landed = stamped.findLast((change) => change.action === 'set-section')
  const section = landed?.action === 'set-section' ? { section: landed.section } : {}
  const writtenFiles: string[] = []
  // A batch whose only events are the name-keyed category ones leaves every card
  // line alone, so the `.md` must not be rewritten: reporting it among the
  // written files would be a lie, and — worse — refreshing a hand-edited file's
  // `.sha256` would launder the user's edit past `detect-changes`.
  if (newContent !== content) {
    await writeFileWithHash(files, filePath, newContent)
    writtenFiles.push(filePath, hashPath(filePath))
  }
  const slug = path.basename(filePath, '.md')
  writtenFiles.push(await appendChangelog(files, filePath, slug, stamped))

  // A deleted line releases its `&N` to the reuse pool, so custom art — or a
  // cover image — left filed under it would surface on whichever card takes the
  // id next.
  const gone = removedLineCardId(newContent, type, resolved, stamped)
  if (gone !== undefined) {
    const refs = await reconcileListRefs(files, filePath, { removed: [gone] })
    writtenFiles.push(...refs.writtenFiles)
  }

  // The categories half of the batch. No `knownCardNames`: this path knows one
  // target line, not the list's surviving names, so a category entry left
  // behind by a removal stays until the next editor save or `ritual cleanup`
  // prunes it — which is exactly what a stale sidecar name is for.
  // The configured vocabulary is passed for the same reason `stageListSave`
  // passes it: it decides the persisted `order`, so two writers that disagreed
  // would churn the sidecar's bytes back and forth on alternating edits.
  const categories = await commitCategoryChanges(files, filePath, stamped, {
    defaultCategories: await loadDefaultCategories(),
  })
  writtenFiles.push(...categories.writtenFiles)

  return { writtenFiles: [...new Set(writtenFiles)], ...section }
}

/**
 * The `&N` of a card line this batch deleted outright, if any: a `remove` change
 * whose line is no longer in the written content. A deck decrement that left the
 * line standing keeps its id — and its art — so it is not reported here.
 */
function removedLineCardId(
  newContent: string,
  type: ListType,
  target: EntryRef,
  changes: readonly CardMutationChange[],
): number | undefined {
  if (target.cardId === undefined) return undefined
  if (!changes.some((change) => change.action === 'remove')) return undefined
  const lines = newContent.split('\n')
  return findTargetLineIndex(lines, type, { name: target.name, cardId: target.cardId }) === -1
    ? target.cardId
    : undefined
}

/**
 * The pure core of {@link applyTargetedChanges}: content in, content out.
 * Throws when the target's line cannot be found or a change kind is not one
 * this path handles.
 */
export function applyTargetedChangesToContent(
  content: string,
  type: ListType,
  target: EntryRef,
  changes: CardMutationChange[],
): string {
  let lines = content.split('\n')
  // Mutated as update events apply, so each rewrite reflects earlier changes —
  // and later changes in the batch match against the line as it now reads.
  const entry: EntryRef = { ...target }
  let removeCopies = 0

  // Each update op finds the line by the entry's CURRENT identity before
  // mutating it, so a structural (no-cardId) match never chases values the
  // line does not carry yet. The matched line's `&N` is adopted so a rewrite
  // never strips an id the target did not happen to carry — its labels
  // token likewise, so a structurally-resolved note or printing edit on a
  // labeled line does not strip the override — and its `[ja]` language token
  // the same way, so a rewrite never silently anglicizes the entry.
  //
  // `ownsLabels` marks the one change that is *about* the labels token
  // (`set-label`): it writes the token wholesale, so neither the adoption nor
  // the refusal below applies — refusing there would make a bad token
  // unrepairable by the very command that exists to replace it.
  const rewriteWith = (mutate: () => void, ownsLabels = false): void => {
    const idx = findTargetLineIndex(lines, type, entry)
    if (idx === -1) throw targetLineGone()
    entry.cardId ??= lineCardIdAt(lines, idx, type)
    entry.language ??= lineLanguageAt(lines, idx, type)
    // Tags likewise: a rewrite about some other field must not strip the
    // line's `#tag` tokens. The tag events mutate the adopted set, so unlike
    // labels there is no "owns the token" exemption to make.
    entry.tags ??= lineTagsAt(lines, idx, type)
    if (supportsAnyLabels(type) && !ownsLabels) {
      const lineLabels = lineLabelsAt(lines, idx, type)
      if ('invalid' in lineLabels) throw conflictingLabelsToken(lineLabels.invalid)
      entry.labels ??= lineLabels.labels
    }
    mutate()
    lines = replaceLineAt(lines, idx, canonicalCardLine(type, entry))
  }

  for (const change of changes) {
    switch (change.action) {
      case 'set-printing':
        rewriteWith(() => {
          // The printing and the finish are written together, so the pair has
          // to hold together. `set-card --finish foil --condition X` on a
          // printing-less line routes here rather than through `set-finish`,
          // and would otherwise slip past the check below.
          //
          // Only a finish this edit *changes* is checked. A condition-only edit
          // carries the line's existing finish forward, and a line created with
          // `[foil]` and no printing is legal (see the add exemption) — refusing
          // there would make such a line uneditable over a field the user never
          // touched.
          const finish = change.finish
          if (finish !== undefined && finish !== entry.finish && !canSetFinish(change, finish)) {
            throw finishWithoutPrinting(finish)
          }
          entry.set = change.set?.toLowerCase()
          entry.collectorNumber = change.collectorNumber
          entry.finish = change.finish
          entry.condition = applyConditionUpdate(change.condition, entry.condition)
        })
        break
      case 'set-finish':
        rewriteWith(() => {
          // A foil/etched token is a claim about a printing. Checked inside the
          // rewrite so an earlier `set-printing` in the same batch counts: the
          // entry is whatever the preceding changes have already made it.
          if (!canSetFinish(entry, change.finish)) throw finishWithoutPrinting(change.finish)
          entry.finish = change.finish
        })
        break
      case 'set-language':
        rewriteWith(() => {
          // `en` must CLEAR the token — the serializers omit it for English,
          // and rewriteWith's `??=` adoption would otherwise keep the line's
          // old `[ja]` alive through the rewrite.
          entry.language = storedLanguage(change.language)
        })
        break
      case 'set-note':
        rewriteWith(() => {
          entry.note = noteOrUndefined(change.note)
        })
        break
      case 'set-label':
        requireSupportedLabels(type, change.labels)
        rewriteWith(() => {
          entry.labels = normalizedOverride(change.labels)
        }, true)
        break
      case 'add-tag':
        rewriteWith(() => {
          entry.tags = withCardTag(entry.tags, change.tag)
        })
        break
      case 'remove-tag':
        rewriteWith(() => {
          entry.tags = withoutCardTag(entry.tags, change.tag)
        })
        break
      case 'set-section':
        requireDeck(type, change.action)
        lines = moveTargetLine(lines, entry, {
          kind: 'named-section',
          section: headingName(change.section),
        })
        break
      case 'set-commander':
        requireDeck(type, change.action)
        lines = moveTargetLine(lines, entry, { kind: 'commander' })
        break
      case 'unset-commander':
        requireDeck(type, change.action)
        lines = moveTargetLine(lines, entry, { kind: 'out-of-commander' })
        break
      case 'remove':
        // Aggregated and applied after the loop (remove-card emits one event
        // per copy and never mixes removes with update events).
        removeCopies += 1
        break
      case 'set-categories':
      case 'rename-category':
      case 'set-category-order':
        // Nothing on the card line changes: categories live in the list's
        // `.categories.json` sidecar. Writing it is the outer
        // `applyTargetedChanges`'s job — this function is pure content in,
        // content out.
        break
      default:
        throw new SyncMessageError(
          syncMessage('domain.list.guard.unhandledAction', { action: change.action }),
        )
    }
  }

  if (removeCopies > 0) {
    lines = removeTargetCopies(lines, type, entry, removeCopies)
  }

  // Keep the file's trailing-newline state: removing the final line must not
  // strip a newline the file had (or add one it deliberately lacked).
  const out = lines.join('\n')
  if (content.endsWith('\n') && !out.endsWith('\n')) return out + '\n'
  return out
}

/**
 * Thrown when a new card line would be appended to a file that ends inside an
 * unclosed code fence. The fence grammar runs an unclosed fence to end of file,
 * so the appended line would be prose: written, reported, and logged to the
 * changelog, then invisible to every later parse.
 */
export function appendIntoOpenFence(): CardCommandError {
  return localizedCommandError(
    'usage_error',
    ExitCode.UsageError,
    'cli.lineMutate.appendIntoOpenFence',
  )
}

/** Thrown when the resolved target's line has vanished between resolve and apply. */
function targetLineGone(): CardCommandError {
  return localizedCommandError(
    'runtime_error',
    ExitCode.RuntimeError,
    'cli.lineMutate.targetLineGone',
  )
}

/** Section and commander moves are deck-line operations only. */
function requireDeck(type: ListType, action: string): void {
  if (type !== 'deck') {
    throw new SyncMessageError(syncMessage('domain.list.guard.deckOnlyAction', { type, action }))
  }
}

/**
 * A label override may only name labels the list type carries — `proxy` on a
 * deck, the whole vocabulary on a collection, none on a wanted list. An empty
 * set (the clear) is legal wherever labels exist at all. Thrown as a plain
 * Error like the other apply-path guards: reaching here means the caller's own
 * flag/route validation let through a change its list type cannot express.
 */
function requireSupportedLabels(type: ListType, labels: readonly SignedCardLabel[]): void {
  const check = checkLabelsForListType(type, labels)
  if (check.ok) return
  throw new SyncMessageError(
    syncMessage('domain.list.guard.unsupportedLabels', {
      reason: nestSync(unsupportedLabelsMessage(type, check.unsupported)),
    }),
  )
}

function findTargetLineIndex(lines: string[], type: ListType, target: EntryRef): number {
  // Front matter is opaque data, never card lines — skip it so a YAML value
  // can't be misread as (or replaced by) a card line. Every list type can
  // carry a block (deck metadata, collection `labels:` defaults).
  const start = frontMatterBodyStart(lines)
  const fenced = markFencedLines(lines, start)
  for (let i = start; i < lines.length; i++) {
    // A card line inside a fenced code block is the user's prose example: it is
    // never a mutation target, so an edit can't land in the middle of a snippet.
    if (fenced[i]) continue
    if (isMatchingLine(type, lines[i]!.trim(), target)) return i
  }
  return -1
}

function isMatchingLine(type: ListType, trimmedLine: string, target: EntryRef): boolean {
  const read = readCardLine(type, trimmedLine)
  if (!read) return false
  const { name, printing, cardId } = read.tokens

  // A freed `&N` goes to the next card added, so in a list that changed since the
  // target was picked it can be another card's.
  if (target.cardId !== undefined) {
    return cardId === target.cardId && findMatchKey(name) === findMatchKey(target.name)
  }

  // Fall back to structural match. Names must match exactly; set/collectorNumber
  // narrow further when both target and line carry them.
  if (name !== target.name) return false
  // Both sides are lowercase already — the grammar normalizes what it reads.
  if (target.set !== undefined && printing?.set !== target.set.toLowerCase()) return false
  if (target.collectorNumber !== undefined && printing?.collectorNumber !== target.collectorNumber)
    return false
  return true
}

/** Fail as an edit of `target` does when its line is no longer in the list. */
export async function requireTargetLine(
  files: ReadFiles,
  type: ListType,
  filePath: string,
  target: EntryRef,
): Promise<void> {
  const lines = (await readExisting(files, filePath)).split('\n')
  if (findTargetLineIndex(lines, type, target) === -1) throw targetLineGone()
}

/** The tokens the card line at `idx` carries, or `undefined` for a non-card line. */
function lineTokensAt(lines: string[], idx: number, type: ListType): LineTokens | undefined {
  return readCardLine(type, lines[idx]!.trim())?.tokens
}

/** The `&N` id carried by the card line at `idx`, if any. */
function lineCardIdAt(lines: string[], idx: number, type: ListType): number | undefined {
  return lineTokensAt(lines, idx, type)?.cardId
}

/** The `[ja]`-style language token carried by the card line at `idx`, if any. */
function lineLanguageAt(lines: string[], idx: number, type: ListType): CardLanguage | undefined {
  return lineTokensAt(lines, idx, type)?.language
}

/**
 * The labels token on a card line: absent or parsed (`labels`), or present but
 * refused (`invalid`, e.g. `[sale,keep]`, or a label the list type does not
 * carry) — the caller must not rewrite such a line, since the re-serialize
 * would silently drop the token.
 */
type LineLabels = { labels: LabelOverride | undefined } | { invalid: string }

/**
 * Weigh a card line's labels against what `type` carries. A token the grammar
 * refuses (`[sale,keep]`, recovered by {@link readCardLine}) and one the type
 * does not carry (`[keep]` on a deck) are the same answer here: the line must
 * not be rewritten from it.
 */
function tokenLabels(read: ReadCardLine | undefined, type: ListType): LineLabels {
  if (read?.invalidLabels !== undefined) return { invalid: read.invalidLabels }
  const labels = read?.tokens.labels
  if (labels === undefined) return { labels: undefined }
  if (unsupportedLabelsFor(type, labels).length > 0) return { invalid: formatLabelOverride(labels) }
  return { labels: [...labels] }
}

/** The labels token carried by the card line at `idx`, if any. */
function lineLabelsAt(lines: string[], idx: number, type: ListType): LineLabels {
  return tokenLabels(readCardLine(type, lines[idx]!.trim()), type)
}

/** The `#tag` tokens carried by the card line at `idx`, or `undefined` for none. */
function lineTagsAt(lines: string[], idx: number, type: ListType): CardTag[] | undefined {
  const tags = readCardLine(type, lines[idx]!.trim())?.tokens.tags
  return tags === undefined ? undefined : [...tags]
}

/**
 * Thrown when a finish would be written onto a line that pins no printing.
 * A usage error, not a runtime one: the fix is to pass `--set`/`--collector-number`
 * in the same invocation, or to pin the printing first.
 */
function finishWithoutPrinting(finish: Finish): CardCommandError {
  return localizedCommandError(
    'usage_error',
    ExitCode.UsageError,
    'cli.lineMutate.finishWithoutPrinting',
    { finish, setFlag: FLAG.set, collectorNumberFlag: FLAG.collectorNumber },
  )
}

/** Thrown when the target line carries a labels token the parser refuses. */
function conflictingLabelsToken(raw: string): CardCommandError {
  return localizedCommandError(
    'usage_error',
    ExitCode.UsageError,
    'cli.lineMutate.conflictingLabels',
    {
      token: raw,
    },
  )
}

/** Replace the line at `idx` with `newLine`, preserving its leading whitespace. */
function replaceLineAt(lines: string[], idx: number, newLine: string): string[] {
  const leading = lines[idx]!.match(/^(\s*)/)?.[1] ?? ''
  const next = [...lines]
  next[idx] = leading + newLine
  return next
}

/**
 * Remove `copies` from the target's line: flat-list entries are one physical
 * card each, so any removal deletes the line; deck lines decrement their
 * quantity and are deleted at zero — mirroring the editor engine.
 */
function removeTargetCopies(
  lines: string[],
  type: ListType,
  target: EntryRef,
  copies: number,
): string[] {
  const idx = findTargetLineIndex(lines, type, target)
  if (idx === -1) throw targetLineGone()
  if (type === 'deck') {
    // The line's own quantity, not the resolved target's — the same
    // stale-target reasoning as the cardId adoption above.
    const lineQuantity = lineTokensAt(lines, idx, 'deck')?.quantity ?? 1
    const remaining = lineQuantity - copies
    if (remaining > 0) {
      const lineLabels = lineLabelsAt(lines, idx, type)
      // A decrement rewrites the line, so a token the parser refuses would be
      // deleted by it — the same silent loss `rewriteWith` refuses, and refused
      // here for the same reason rather than left to a guard this path skips.
      if ('invalid' in lineLabels) throw conflictingLabelsToken(lineLabels.invalid)
      const entry: EntryRef = {
        ...target,
        quantity: remaining,
        cardId: target.cardId ?? lineCardIdAt(lines, idx, type),
        language: target.language ?? lineLanguageAt(lines, idx, type),
        // A decrement must not strip the line's `[proxy]` override, nor its tags.
        labels: target.labels ?? lineLabels.labels,
        tags: target.tags ?? lineTagsAt(lines, idx, type),
      }
      return replaceLineAt(lines, idx, canonicalCardLine(type, entry))
    }
  }
  return [...lines.slice(0, idx), ...lines.slice(idx + 1)]
}

// ── Deck section moves ────────────────────────────────────────────────────────

/** Where a deck line move lands, mirroring the editor engine's placement rules. */
type MoveDestination =
  | { kind: 'named-section'; section: string } // findOrCreateSection: exact name, created at the end
  | { kind: 'commander' } // first commander-named section, created at the front
  | { kind: 'out-of-commander' } // unset-commander: moves ONLY a card in a commander section

type HeadingLine = { index: number; level: number; name: string }

/**
 * Whether a raw file line is a deck card line — the placement scans' question,
 * which is about where the cards *are*, not what they say. Prose is not a card
 * line even though the grammar would read a bare name as one, so this goes
 * through {@link readCardLine}'s candidate rule like every other file scan.
 */
function isDeckCardLine(line: string): boolean {
  return readCardLine('deck', line.trim()) !== undefined
}

/**
 * The deck's section headings. A leading level-1 heading with no card lines of
 * its own is the document title (`# My Deck`), not a section. Note that
 * `parseDeckText` now treats the first H1 as the title unconditionally, so a
 * card sitting directly under it is in the synthetic Main bucket there but is
 * reported under the title's name here; reconciling the two is deferred.
 */
function deckHeadings(lines: string[]): HeadingLine[] {
  const all: HeadingLine[] = []
  const start = frontMatterBodyStart(lines)
  const fenced = markFencedLines(lines, start)
  for (let index = start; index < lines.length; index++) {
    // A `## ...` line inside a fenced code block is prose, not a section.
    if (fenced[index]) continue
    const heading = parseHeading(lines[index]!)
    if (heading) all.push({ index, level: heading.level, name: heading.text })
  }
  const first = all[0]
  if (first !== undefined && first.level === 1 && !sectionHasCardLine(lines, all, first)) {
    return all.slice(1)
  }
  return all
}

/** Whether the block from `heading` to the next heading contains a card line. */
function sectionHasCardLine(
  lines: string[],
  headings: HeadingLine[],
  heading: HeadingLine,
): boolean {
  const next = headings.find((h) => h.index > heading.index)
  const end = next ? next.index : lines.length
  const fenced = markFencedLines(lines, frontMatterBodyStart(lines))
  for (let i = heading.index + 1; i < end; i++) {
    if (!fenced[i] && isDeckCardLine(lines[i]!)) return true
  }
  return false
}

/** The heading governing `lineIdx`, or null when the line precedes every heading. */
function headingAbove(headings: HeadingLine[], lineIdx: number): HeadingLine | null {
  let found: HeadingLine | null = null
  for (const heading of headings) {
    if (heading.index < lineIdx) found = heading
    else break
  }
  return found
}

/**
 * The last card line above every heading — the deck's leading bucket, which
 * the parser reads as a synthetic `Main` section — or -1 when no card line
 * precedes the first heading. Front matter and fenced lines are skipped.
 */
function lastLeadingCardIndex(lines: string[], headings: HeadingLine[]): number {
  const start = frontMatterBodyStart(lines)
  const end = headings[0]?.index ?? lines.length
  const fenced = markFencedLines(lines, start)
  let last = -1
  for (let i = start; i < end; i++) {
    if (!fenced[i] && isDeckCardLine(lines[i]!)) last = i
  }
  return last
}

/**
 * A deck section as this engine addresses it: the leading bucket of card lines
 * above every heading, or a heading by name (which may not exist yet).
 */
type DeckSectionRef = { kind: 'leading' } | { kind: 'heading'; name: string }

/**
 * The section a requested name means in this file, resolved exactly as the
 * change reducer resolves it against the parsed deck (`resolveSectionName`):
 * the candidates are the deck's sections in parse order, the leading bucket
 * first — under the parser's own name for it, `Main` — when card lines
 * precede the first heading. Two engines resolving against different lists
 * would place the same request in different sections.
 */
function resolveDeckSection(lines: string[], requested: string): DeckSectionRef {
  const headings = deckHeadings(lines)
  const leading = lastLeadingCardIndex(lines, headings) !== -1
  const names = [...(leading ? [DEFAULT_SECTION] : []), ...headings.map((h) => h.name)]
  const name = resolveSectionName(names, requested)
  return leading && name === DEFAULT_SECTION ? { kind: 'leading' } : { kind: 'heading', name }
}

/**
 * Where an unqualified add (or a card leaving the command zone) lands: the
 * leading bucket when the deck has one — it is the parsed deck's first
 * section — else the first heading `isDefaultAddSection` accepts. `undefined`
 * when there is neither, and a `## Main` must be created.
 */
function defaultAddSection(lines: string[], headings: HeadingLine[]): DeckSectionRef | undefined {
  if (lastLeadingCardIndex(lines, headings) !== -1) return { kind: 'leading' }
  const heading = headings.find((h) => isDefaultAddSection(h.name))
  return heading === undefined ? undefined : { kind: 'heading', name: heading.name }
}

/** Whether the line at `lineIdx` sits in `section`. */
function lineInSection(headings: HeadingLine[], lineIdx: number, section: DeckSectionRef): boolean {
  const heading = headingAbove(headings, lineIdx)
  return section.kind === 'leading' ? heading === null : heading?.name === section.name
}

/**
 * `lines` with `cardLine` joined to `section`: after the section's last card
 * line, or — for a heading the deck lacks — under a new heading appended at
 * the end of the file, exactly one blank line before it.
 */
function insertIntoSection(lines: string[], cardLine: string, section: DeckSectionRef): string[] {
  const headings = deckHeadings(lines)
  if (section.kind === 'leading') {
    const last = lastLeadingCardIndex(lines, headings)
    return [...lines.slice(0, last + 1), cardLine, ...lines.slice(last + 1)]
  }
  const heading = headings.find((h) => h.name === section.name)
  if (heading) {
    const insertAt = insertionIndexFor(lines, headings, heading)
    return [...lines.slice(0, insertAt), cardLine, ...lines.slice(insertAt)]
  }
  if (endsInsideOpenFence(lines.join('\n'))) throw appendIntoOpenFence()
  const trimmedEnd = [...lines]
  while (trimmedEnd.length > 0 && trimmedEnd[trimmedEnd.length - 1]!.trim() === '') {
    trimmedEnd.pop()
  }
  return [...trimmedEnd, '', sectionHeading(section.name), cardLine, '']
}

/**
 * The insertion index for a card line joining the section that starts at
 * `heading`: after the section's last card line, or directly after the heading
 * when it has none — matching the engine's push-to-end placement.
 */
function insertionIndexFor(lines: string[], headings: HeadingLine[], heading: HeadingLine): number {
  const nextHeading = headings.find((h) => h.index > heading.index)
  const end = nextHeading ? nextHeading.index : lines.length
  const fenced = markFencedLines(lines, frontMatterBodyStart(lines))
  let insertAt = heading.index + 1
  for (let i = heading.index + 1; i < end; i++) {
    // A fenced example line is not the section's last card line: inserting
    // after it would drop the new card inside the code block.
    if (!fenced[i] && isDeckCardLine(lines[i]!)) insertAt = i + 1
  }
  return insertAt
}

/**
 * Move the target's line to `destination`, deck files only. Idempotent when the
 * line already sits in the destination (for `out-of-commander`, anywhere outside
 * a commander section is the requested end state, mirroring the engine). Only
 * the card line itself moves; every other line stays in place, and a missing
 * destination section is created where the editor engine would create it.
 */
function moveTargetLine(lines: string[], target: EntryRef, destination: MoveDestination): string[] {
  const idx = findTargetLineIndex(lines, 'deck', target)
  if (idx === -1) throw targetLineGone()
  const headings = deckHeadings(lines)
  const current = headingAbove(headings, idx)
  const cardLine = lines[idx]!
  const without = (): string[] => [...lines.slice(0, idx), ...lines.slice(idx + 1)]

  if (destination.kind === 'named-section') {
    // A named section means the deck's own section of that name or role, the
    // same resolution the change reducer applies — the leading bucket included.
    const section = resolveDeckSection(lines, destination.section)
    if (lineInSection(headings, idx, section)) return lines
    return insertIntoSection(without(), cardLine, section)
  }

  if (destination.kind === 'out-of-commander') {
    // A line above every heading belongs to the synthetic Main section.
    if (current === null || !isCommanderSection(current.name)) return lines
    // Lands where the engine's unqualified add would.
    const rest = without()
    const section = defaultAddSection(rest, deckHeadings(rest)) ?? {
      kind: 'heading',
      name: DEFAULT_SECTION,
    }
    return insertIntoSection(rest, cardLine, section)
  }

  if (current !== null && isCommanderSection(current.name)) return lines
  const rest = without()
  const remainingHeadings = deckHeadings(rest)
  const existing = remainingHeadings.find((h) => isCommanderSection(h.name))
  if (existing) return insertIntoSection(rest, cardLine, { kind: 'heading', name: existing.name })
  if (remainingHeadings.length > 0) {
    // The engine unshifts a fresh Commander section in front of the others.
    const firstHeading = remainingHeadings[0]!.index
    return [
      ...rest.slice(0, firstHeading),
      sectionHeading(COMMANDER_SECTION),
      cardLine,
      '',
      ...rest.slice(firstHeading),
    ]
  }
  return insertIntoSection(rest, cardLine, { kind: 'heading', name: COMMANDER_SECTION })
}

// ── Deck adds ─────────────────────────────────────────────────────────────────

/** Where a deck add places a card the deck does not already carry. */
export type DeckAddPlacement = {
  /** Explicit `## <name>` section — created at the end of the file when missing. */
  section?: string
  /** Land the card in the Commander section, exactly as `set-commander` does. */
  commander?: boolean
}

/** The custom art of the deck line with this `&N`, which a merge must match. */
export type DeckLineArt = LandingArt['onLine']

/** What a deck add did, for the caller's success payload and changelog. */
export type DeckAddOutcome = {
  /** The `&N` the card's line carries — freshly allocated, or the merged line's own. */
  cardId: number
  /** The line's quantity after the add (the merged line's new total, or the copies added). */
  quantity: number
  /** The section the card's line ended up in. */
  section: string
  /** True when the copies landed on a line the deck already had. */
  merged: boolean
}

export type DeckAddResult = { content: string; outcome: DeckAddOutcome }

/**
 * Add `copies` of `card` to a deck's markdown, one copy at a time — the same
 * per-copy semantics as the editor engine's `add` event (`quantity += 1`), and
 * the same placement rules: a line for the same card **and the same printing**
 * absorbs the copies — within the requested section when one is given (the
 * deck's own section that name means, per `resolveSectionName`), anywhere in
 * the deck otherwise — else a new line is appended at the end of the target
 * section (the requested one, else the first non-commander, non-sideboard
 * section, else a freshly created `## Main`).
 *
 * Line-preserving like the rest of this module: only the merged line is
 * rewritten, or one line inserted. Nothing else in the file is touched.
 */
export function applyDeckAddToContent(
  content: string,
  card: EntryRef,
  copies: number,
  placement: DeckAddPlacement,
  artOf: DeckLineArt,
): DeckAddResult {
  if (!Number.isInteger(copies) || copies < 1) {
    throw new SyncMessageError(
      syncMessage('domain.list.guard.noCopies', { copies: String(copies) }),
    )
  }
  let lines = content.split('\n')
  let cardId = card.cardId
  let quantity = 0
  let merged = false
  const listLabels = listDefaultLabelsInLines('deck', lines)
  const scope =
    placement.section === undefined
      ? undefined
      : resolveDeckSection(lines, headingName(placement.section))

  for (let copy = 0; copy < copies; copy++) {
    const idx = findDeckMergeLineIndex(lines, card, cardId, { listLabels, artOf, section: scope })
    if (idx !== -1) {
      if (copy === 0) merged = true
      // Rewrite from the line's OWN fields, not the incoming card's: a merge
      // target may carry an `&N` the caller never had, which an add must not drop.
      const existing = parseDeckLineEntry(lines[idx]!) ?? card
      cardId ??= existing.cardId ?? allocateNextIdFromContent(lines.join('\n')).nextId
      quantity = (existing.quantity ?? 1) + 1
      lines = replaceLineAt(
        lines,
        idx,
        canonicalCardLine('deck', { ...existing, quantity, cardId }),
      )
      continue
    }
    // Allocate against the file as it now reads, so an id freed by an earlier
    // removal is reused exactly as the pool intends.
    cardId ??= allocateNextIdFromContent(lines.join('\n')).nextId
    quantity = 1
    lines = insertDeckCardLine(
      lines,
      canonicalCardLine('deck', { ...card, quantity, cardId }),
      scope,
    )
  }

  const withCommander = placement.commander
    ? moveTargetLine(lines, { ...card, cardId }, { kind: 'commander' })
    : lines

  const finalIdx = findTargetLineIndex(withCommander, 'deck', { ...card, cardId })
  const section =
    (finalIdx !== -1 ? headingAbove(deckHeadings(withCommander), finalIdx)?.name : undefined) ??
    DEFAULT_SECTION

  const out = withCommander.join('\n')
  // Both loop branches assign an id (allocating one when a merge target had
  // none), and the guard above makes at least one iteration run.
  if (cardId === undefined) {
    throw new SyncMessageError(syncMessage('domain.list.guard.noCardId'))
  }
  return {
    content: content.endsWith('\n') && !out.endsWith('\n') ? out + '\n' : out,
    outcome: { cardId, quantity, section, merged },
  }
}

/**
 * Apply a deck add and persist it: write the file through the `.sha256`
 * sidecar, then append one changelog block holding **one add event per copy**
 * (the system-wide invariant — events carry no quantity) plus a
 * `set-commander` event when the add was directed at the commander section.
 */
export async function applyDeckAdd(
  files: ListFiles,
  filePath: string,
  card: EntryRef,
  copies: number,
  placement: DeckAddPlacement = {},
): Promise<DeckAddOutcome & TargetedMutateResult> {
  const content = await readExisting(files, filePath)
  const { content: newContent, outcome } = applyDeckAddToContent(
    content,
    card,
    copies,
    placement,
    (await loadLandingArt(files, filePath, [])).onLine,
  )
  await writeFileWithHash(files, filePath, newContent)
  const changes: CardMutationChange[] = []
  for (let copy = 0; copy < copies; copy++) {
    changes.push(
      createAddChange(card.name, {
        ...printingOptionsFrom(card),
        labels: card.labels,
        tags: card.tags,
        // The section the copies actually landed in, which is not always the
        // requested one: copies merge onto an existing line wherever it lives.
        section: outcome.section,
        cardId: outcome.cardId,
      }),
    )
  }
  if (placement.commander) {
    changes.push(createSetCommanderChange(card.name, { cardId: outcome.cardId }))
  }
  const slug = path.basename(filePath, '.md')
  const changelogPath = await appendChangelog(files, filePath, slug, changes)
  return { ...outcome, writtenFiles: [filePath, hashPath(filePath), changelogPath] }
}

/** What {@link findDeckMergeLineIndex} judges lines by, and the section it looks in. */
type DeckMergeSearch = {
  listLabels: readonly CardLabel[] | undefined
  artOf: DeckLineArt
  section: DeckSectionRef | undefined
}

/**
 * The line `card`'s copies should merge onto: the `&N` line when one is known,
 * otherwise a line for the same name whose printing (set, collector number,
 * finish, condition, language), effective labels, tags, note and custom art are
 * identical — the change reducer's rule (`mergesOntoCard`), which keeps any other
 * copy on its own line. Labels are part of that identity because they are part of
 * what the copies *are*: a proxy must not disappear into the line holding the
 * real card, nor confer its `[proxy]` on a real one added beside it.
 *
 * A `section` scopes the name-and-printing search (never the `&N` one) to the
 * lines under that heading, as the change reducer scopes an `add` naming its
 * section.
 */
function findDeckMergeLineIndex(
  lines: string[],
  card: EntryRef,
  cardId: number | undefined,
  { listLabels, artOf, section }: DeckMergeSearch,
): number {
  const landing = { listLabels, art: { ...NO_LANDING_ART, onLine: artOf } }
  const start = frontMatterBodyStart(lines)
  const fenced = markFencedLines(lines, start)
  const headings = section === undefined ? [] : deckHeadings(lines)
  for (let i = start; i < lines.length; i++) {
    // Copies never merge onto a fenced example line.
    if (fenced[i]) continue
    const read = readCardLine('deck', lines[i]!.trim())
    if (read === undefined) continue
    const tokens = read.tokens
    if (cardId !== undefined) {
      if (tokens.cardId === cardId) return i
      continue
    }
    if (tokens.name !== card.name) continue
    if (section !== undefined && !lineInSection(headings, i, section)) continue
    // A token this file cannot re-emit is never a merge target: the rewrite
    // would delete it, and its labels cannot be compared against the incoming
    // card's. The copies get their own line instead.
    const labels = tokenLabels(read, 'deck')
    if ('invalid' in labels) continue
    const line: Card = {
      quantity: 1,
      name: tokens.name,
      set: tokens.printing?.set,
      collectorNumber: tokens.printing?.collectorNumber,
      finish: tokens.finish,
      condition: tokens.condition,
      language: tokens.language,
      labels: labels.labels,
      tags: normalizedTags(tokens.tags),
      note: tokens.note,
      cardId: tokens.cardId,
    }
    if (mergesOntoCard(line, card.name, card, landing)) return i
  }
  return -1
}

/**
 * The `&N`s of the deck lines whose labels token the parser refuses. A parse
 * reads them without labels, so nothing may judge them the same card as another
 * line, or rewrite them: either would delete the token the user wrote.
 */
export function refusedLabelIds(content: string): Set<number> {
  const lines = content.split('\n')
  const start = frontMatterBodyStart(lines)
  const fenced = markFencedLines(lines, start)
  const refused = new Set<number>()
  for (let i = start; i < lines.length; i++) {
    if (fenced[i]) continue
    const read = readCardLine('deck', lines[i]!.trim())
    const cardId = read?.tokens.cardId
    if (cardId !== undefined && 'invalid' in tokenLabels(read, 'deck')) refused.add(cardId)
  }
  return refused
}

/**
 * Fold each combined line of a deck's markdown into its survivor, editing only
 * those lines: the survivor's quantity grows by the folded copies and the folded
 * line goes, so everything the parser does not own (prose, fenced blocks, a line
 * it cannot read) stays as written.
 */
export function foldDeckLinesInContent(
  content: string,
  combines: readonly DeckLineCombine[],
): string {
  let lines = content.split('\n')
  for (const { survivorId, foldedId, folded } of combines) {
    const survivor = findTargetLineIndex(lines, 'deck', { name: folded.name, cardId: survivorId })
    const foldedAt = findTargetLineIndex(lines, 'deck', { name: folded.name, cardId: foldedId })
    const entry = survivor === -1 ? undefined : parseDeckLineEntry(lines[survivor]!)
    if (entry === undefined || foldedAt === -1) throw targetLineGone()
    const quantity = (entry.quantity ?? 1) + folded.quantity
    lines = replaceLineAt(lines, survivor, canonicalCardLine('deck', { ...entry, quantity }))
    lines.splice(foldedAt, 1)
  }
  return lines.join('\n')
}

/**
 * Read a deck card line back into an {@link EntryRef} — every field the line
 * carries, including the `{note}` and `&N` a merging add must preserve.
 * Returns undefined for a line that is not a card line.
 *
 * Throws {@link conflictingLabelsToken} for a line whose labels token the
 * parser (or the deck vocabulary) refuses: the caller is about to rewrite this
 * line, and a dropped token would take the user's override with it — the same
 * refusal the edit paths make in `rewriteWith`.
 */
function parseDeckLineEntry(line: string): EntryRef | undefined {
  const read = readCardLine('deck', line.trim())
  if (read === undefined) return undefined
  const { name, quantity, printing, finish, condition, language, tags, note, cardId } = read.tokens
  return {
    name,
    quantity,
    set: printing?.set,
    collectorNumber: printing?.collectorNumber,
    finish,
    condition,
    language,
    labels: deckLineLabels(read),
    tags: tags === undefined ? undefined : [...tags],
    note: noteOrUndefined(note),
    cardId,
  }
}

/**
 * A deck line's labels, narrowed to the deck vocabulary — `undefined` for a
 * line with no token. A token the deck grammar refuses throws rather than
 * resolving to "no labels": the caller is rewriting this line, and "no labels"
 * would delete the override.
 */
function deckLineLabels(read: ReadCardLine): LabelOverride | undefined {
  const result = tokenLabels(read, 'deck')
  if ('invalid' in result) throw conflictingLabelsToken(result.invalid)
  return result.labels
}

/**
 * Insert a new card line at the end of its section: the requested section when
 * there is one, otherwise where `resolveDefaultAddSection` would put it — the
 * leading bucket of card lines above every heading, else the first section
 * `isDefaultAddSection` accepts — so a deck organized as `## Mainboard` never
 * grows a second `## Main`, and a headless deck never gains one at all. A
 * missing section is appended at the end of the file, exactly one blank line
 * before it.
 */
function insertDeckCardLine(
  lines: string[],
  cardLine: string,
  section: DeckSectionRef | undefined,
): string[] {
  const target = section ?? defaultAddSection(lines, deckHeadings(lines))
  return insertIntoSection(lines, cardLine, target ?? { kind: 'heading', name: DEFAULT_SECTION })
}
