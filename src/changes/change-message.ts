/**
 * The **single** display renderer for change events.
 *
 * Ritual describes a change twice, on purpose, and the two must never be
 * confused:
 *
 * 1. `formatChangeCore` (`src/change-event.ts`) serializes the `.changes.md`
 *    prose line beside the typed event `changelog-blocks.ts` persists. It is a
 *    data format — frozen English, never imports `src/i18n`.
 * 2. This module renders the same change *for a human to read*, in the active
 *    UI locale, and is the only place that does. The CLI's pending-change
 *    output, the public site's changelog modal, and the admin/public editors
 *    all go through {@link changeMessage} — collapsing the duplicated wording
 *    `src/site/changelog-format.ts` used to carry beside `formatChangeCore`.
 *
 * One shape reaches it — a typed {@link ChangeEvent} — normalized into
 * {@link DisplayChange} first: a pending change is described in the present
 * tense with its `&N` (it has not been saved yet); a change read back out of a
 * persisted file ({@link displayHistoryChange}) in the past tense without it.
 *
 * Browser-safe: no `node:` imports.
 */

import {
  formatFinishConditionTail,
  formatPrintingAnnotation,
  type ChangeAction,
  type ChangeEvent,
  type ListRef,
  unhandledChangeAction,
} from './change-event'
import { formatLabelOverride } from '../card/card-labels'
import { formatCardCategories } from '../card/card-categories'
import { FINISH_CHIP_LABELS, isFinish } from '../card/finish-condition'
import { sectionNameParam } from '../list/deck-format'
import { MAIN_BOARD, type Board } from '../list/deck'
import { currentLocale } from '../i18n/runtime'
import {
  tIn,
  tSegmentsDynamic,
  type MessageParams,
  type MessageRef,
  type RenderParams,
} from '../i18n/t'
import type { MessageKey } from '../i18n/messages/en'
import type { LocaleTag, MessageSegment } from '../i18n/types'
import {
  renderSyncParam,
  syncLanguage,
  syncRef,
  type SyncLanguageParam,
  type SyncMessageParams,
  type SyncMessageRef,
  type SyncText,
} from '../sync/message'

// ---------------------------------------------------------------------------
// The normalized input
// ---------------------------------------------------------------------------

/**
 * Whether the change is being described before it is saved (`present` — "Add
 * Sol Ring") or after (`past` — "Added Sol Ring"). Carried as a `$select`
 * parameter rather than as two key families so a translator writes one entry
 * per action and inflects it however the target language needs.
 */
export type ChangeTense = 'present' | 'past'

/**
 * A change reduced to exactly what the renderer interpolates. Every field is
 * already a display fragment: the caller has resolved printings, labels and
 * list references, so {@link changeMessage} is a pure key/params lookup with no
 * second formatting pass hiding inside it.
 */
export type DisplayChange = {
  action: ChangeAction
  tense: ChangeTense
  /** The card name, or `''` for the section-structural actions, which name no card. */
  cardName: string
  /** ` &5`, or `''` when the change carries no card ID. */
  idSuffix: string
  /** ` (NEO:234) [foil] [LP] [ja]` — already space-prefixed, or `''`. */
  annotation: string
  /** A non-main deck board (`Sideboard`) in the UI locale, or `undefined` for the main board. */
  board?: string
  /** The finish name for `set-finish` (`foil`), already in the UI locale. */
  finish?: string
  /** `NEO:234 [foil]` for `set-printing`; `undefined` means "no specific printing". */
  printing?: string
  /** The language name for `set-language`, already rendered in the UI locale. */
  language?: string
  /** The note body for `set-note`; `''` means the note was cleared. */
  note?: string
  /**
   * The override's comma-joined label tokens for `set-label` (`trade,no-sale`) —
   * the card line's own `[…]` token, shown as grammar like the printing
   * annotation; `''` means the override was cleared.
   */
  labels?: string
  /** The tag for `add-tag` / `remove-tag`, as the owner wrote it (`Card Draw`); the template quotes it. */
  tag?: string
  /**
   * The section name for the section-structural actions and `set-section` — a
   * known board in the UI locale, any other section as written.
   */
  section?: string
  /** The new section name for `rename-section`, rendered like {@link DisplayChange.section}. */
  newSection?: string
  /** The other list's rendered name for `move-from` / `move-to`. */
  list?: string
  /** Comma-joined categories for `set-categories`, primary first; `''` means cleared. */
  categories?: string
  /** The existing category name for `rename-category`. */
  category?: string
  /** The new category name for `rename-category`. */
  newCategory?: string
  /** Comma-joined vocabulary for `set-category-order`; `''` means cleared. */
  order?: string
}

// ---------------------------------------------------------------------------
// The message
// ---------------------------------------------------------------------------

/**
 * A message key plus the parameters it needs — the same `{ messageKey,
 * messageParams }` pair API responses and error envelopes carry, so a change
 * can cross a wire and be rendered in the reader's locale rather than the
 * writer's.
 *
 * The params are type-erased here because the key varies per action; they are
 * checked against the catalog at construction by {@link buildMessage}.
 */
export type ChangeMessage = MessageRef & {
  params: RenderParams
}

/**
 * Build a {@link ChangeMessage}, checking the params against the key's catalog
 * entry. This is where the compile-time guarantee lives: rename a placeholder
 * in `domain.ts` and every branch below stops compiling.
 */
function buildMessage<K extends MessageKey>(key: K, params: MessageParams<K>): ChangeMessage {
  return { key, params }
}

/**
 * Render a built message. {@link tSegmentsDynamic} re-attaches the params to
 * their key after {@link ChangeMessage} erased the relationship; it is sound
 * because {@link buildMessage} is the only constructor and it checked them.
 */
function renderMessage(message: ChangeMessage, locale: LocaleTag): MessageSegment[] {
  return tSegmentsDynamic(locale, message.key, message.params)
}

/**
 * The message key and parameters describing a change. **The single display
 * renderer** — every user-facing surface goes through here, and nothing else
 * may re-implement the 21-action wording.
 */
export function changeMessage(change: DisplayChange): ChangeMessage {
  const tense = change.tense
  const name = change.cardName
  const id = change.idSuffix
  const annotation = change.annotation
  const section = change.section ?? ''

  switch (change.action) {
    case 'add':
      return change.board === undefined
        ? buildMessage('domain.change.add', { tense, name, annotation, id })
        : buildMessage('domain.change.addToBoard', {
            tense,
            name,
            annotation,
            board: change.board,
            id,
          })
    case 'remove':
      return change.board === undefined
        ? buildMessage('domain.change.remove', { tense, name, annotation, id })
        : buildMessage('domain.change.removeFromBoard', {
            tense,
            name,
            annotation,
            board: change.board,
            id,
          })
    case 'set-commander':
      return buildMessage('domain.change.setCommander', { name, id })
    case 'unset-commander':
      return buildMessage('domain.change.unsetCommander', { name, id })
    case 'set-finish':
      return buildMessage('domain.change.setFinish', { name, finish: change.finish ?? '', id })
    case 'set-printing':
      return change.printing === undefined
        ? buildMessage('domain.change.setPrintingNone', { name, id })
        : buildMessage('domain.change.setPrinting', { name, printing: change.printing, id })
    case 'set-language':
      return buildMessage('domain.change.setLanguage', {
        name,
        language: change.language ?? '',
        id,
      })
    case 'set-note':
      // An empty note is a clear, not a set — the same fold `formatChangeCore`
      // applies, so the two descriptions of one event stay in step.
      return change.note
        ? buildMessage('domain.change.setNote', { name, id, note: change.note })
        : buildMessage('domain.change.clearNote', { tense, name, id })
    case 'set-label':
      return change.labels
        ? buildMessage('domain.change.setLabels', { name, id, labels: change.labels })
        : buildMessage('domain.change.clearLabels', { tense, name, id })
    case 'add-tag':
      return buildMessage('domain.change.addTag', { tense, name, id, tag: change.tag ?? '' })
    case 'remove-tag':
      return buildMessage('domain.change.removeTag', { tense, name, id, tag: change.tag ?? '' })
    case 'move-from':
      return buildMessage('domain.change.moveToList', {
        tense,
        name,
        annotation,
        id,
        list: change.list ?? '',
      })
    case 'move-to':
      return buildMessage('domain.change.moveFromList', {
        tense,
        name,
        annotation,
        id,
        list: change.list ?? '',
      })
    case 'add-section':
      return buildMessage('domain.change.addSection', { tense, section })
    case 'remove-section':
      return buildMessage('domain.change.removeSection', { tense, section })
    case 'rename-section':
      return buildMessage('domain.change.renameSection', {
        tense,
        section,
        newSection: change.newSection ?? '',
      })
    case 'set-section':
      return buildMessage('domain.change.setSection', { tense, name, section, id })
    case 'set-categories':
      // An empty list is a clear, not a set — the same fold `formatChangeCore`
      // applies, so the two descriptions of one event stay in step.
      return change.categories
        ? buildMessage('domain.change.setCategories', { name, categories: change.categories })
        : buildMessage('domain.change.clearCategories', { tense, name })
    case 'rename-category':
      return buildMessage('domain.change.renameCategory', {
        tense,
        category: change.category ?? '',
        newCategory: change.newCategory ?? '',
      })
    case 'set-category-order':
      return change.order
        ? buildMessage('domain.change.setCategoryOrder', { order: change.order })
        : buildMessage('domain.change.clearCategoryOrder', { tense })
    default:
      return unhandledChangeAction(change.action)
  }
}

/**
 * A change rendered as ordered text/parameter segments, so a UI can wrap one
 * parameter in markup — the public site turns the `name` segment into a
 * clickable card link. The translator keeps full control of word order, which
 * the previous `{ prefix, suffix }` split could not offer.
 */
export function changeSegments(change: DisplayChange): MessageSegment[] {
  return renderMessage(changeMessage(change), currentLocale())
}

/** A change rendered as one flat string in the active UI locale. */
export function renderChange(change: DisplayChange): string {
  let out = ''
  for (const segment of changeSegments(change)) out += segment.value
  return out
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

/** The `&5` suffix a live change carries; section-meta changes carry no card. */
function idSuffixOf(change: ChangeEvent): string {
  const cardId = 'cardId' in change ? change.cardId : undefined
  // A line no save has written yet has no `&N` to show, only a placeholder.
  return cardId === undefined || cardId < 0 ? '' : ` &${cardId}`
}

/**
 * A non-main board, named for its reader, or `undefined` — the main board is
 * never annotated.
 */
function boardOf(board: Board | undefined): SyncText | undefined {
  return board !== undefined && board !== MAIN_BOARD ? sectionNameParam(board) : undefined
}

/**
 * A `set-finish` finish named for its reader (`foil`, lower case as it sits
 * mid-sentence); a token the vocabulary does not know is shown as it is.
 */
function finishPart(finish: string): SyncText {
  return isFinish(finish) ? syncRef(FINISH_CHIP_LABELS[finish]) : finish
}

/**
 * The other list of a move, named for display (`Deck 'Standard Burn'`) in
 * `locale`. The display counterpart of `listRefLabel`, whose English is spliced
 * into persisted changelog lines and must never follow the UI locale.
 */
export function listRefDisplay(ref: ListRef, locale: LocaleTag = currentLocale()): string {
  return tIn(locale, 'domain.change.listRef', { type: ref.type, name: ref.name })
}

/** {@link listRefDisplay} unrendered, for a message that nests it. */
export function listRefMessage(ref: ListRef): SyncMessageRef {
  return syncRef('domain.change.listRef', { type: ref.type, name: ref.name })
}

/** The `NEO:234 [foil] [ja]` descriptor, or `undefined` for "no specific printing". */
function printingDescriptor(
  set: string | undefined,
  collectorNumber: string | undefined,
  finish: string | undefined,
  condition: string | undefined,
  language: string | undefined,
): string | undefined {
  if (!set || !collectorNumber) return undefined
  const tail = formatFinishConditionTail(finish, condition, language)
  return `${set.toUpperCase()}:${collectorNumber}${tail}`
}

/**
 * The parts of a {@link DisplayChange} that depend on the reader's locale, held
 * unrendered: the language name of a `set-language`, the other list of a move,
 * a finish, and every board or section name (a known board is translated).
 * Each key is also the catalog placeholder it fills, so {@link changeRef} can
 * hand them on as nested params and {@link displayChangeFromEvent} can render
 * them — the one list of what a description renders in a locale.
 */
type LocaleParts = {
  language?: SyncLanguageParam
  list?: SyncMessageRef
  finish?: SyncText
  board?: SyncText
  section?: SyncText
  newSection?: SyncText
}

/** Every {@link LocaleParts} key — what {@link splitLocaleParts} takes out. */
const LOCALE_PART_KEYS = [
  'language',
  'list',
  'finish',
  'board',
  'section',
  'newSection',
] as const satisfies readonly (keyof LocaleParts)[]

/** A locale part missing from {@link LOCALE_PART_KEYS} is a compile error here. */
type UnlistedLocalePart = Exclude<keyof LocaleParts, (typeof LOCALE_PART_KEYS)[number]>
const LOCALE_PART_KEYS_COMPLETE: [UnlistedLocalePart] extends [never] ? true : UnlistedLocalePart =
  true
void LOCALE_PART_KEYS_COMPLETE

/** The fields of a description that read no locale. */
type PlainParts = Omit<DisplayChange, keyof LocaleParts>

/** A change normalized with its locale-dependent parts still unrendered. */
type ChangeParts = PlainParts & LocaleParts

/** {@link ChangeParts} split into the plain fields and the deferred locale parts. */
type SplitParts = { plain: PlainParts; deferred: LocaleParts }

/**
 * Take every locale part out of `parts`, by {@link LOCALE_PART_KEYS} — the one
 * place both consumers learn which fields are deferred, so a new locale part can
 * never ride along in the plain fields unrendered or be dropped.
 */
function splitLocaleParts(parts: ChangeParts): SplitParts {
  const { language, list, finish, board, section, newSection, ...plain } = parts
  const locale: LocaleParts = { language, list, finish, board, section, newSection }
  const deferred: LocaleParts = {}
  const take = <K extends keyof LocaleParts>(key: K): void => {
    const part = locale[key]
    if (part !== undefined) deferred[key] = part
  }
  for (const key of LOCALE_PART_KEYS) take(key)
  return { plain, deferred }
}

/**
 * The one adapter from a {@link ChangeEvent} to what its description
 * interpolates. Reads no locale: every part that would follow one is a
 * {@link LocaleParts} entry, which {@link splitLocaleParts} hands both consumers.
 */
function changeParts(change: ChangeEvent, tense: ChangeTense): ChangeParts {
  const base: ChangeParts = {
    action: change.action,
    tense,
    cardName: 'cardName' in change ? change.cardName : '',
    idSuffix: idSuffixOf(change),
    annotation: '',
  }

  switch (change.action) {
    case 'add':
      return { ...base, annotation: formatPrintingAnnotation(change), board: boardOf(change.board) }
    case 'remove':
      return { ...base, annotation: formatPrintingAnnotation(change), board: boardOf(change.board) }
    case 'set-finish':
      return { ...base, finish: finishPart(change.finish) }
    case 'set-printing':
      return {
        ...base,
        printing: printingDescriptor(
          change.set,
          change.collectorNumber,
          change.finish,
          change.condition,
          change.language,
        ),
      }
    case 'set-language':
      return { ...base, language: syncLanguage(change.language) }
    case 'set-note':
      return { ...base, note: change.note }
    case 'set-label':
      return { ...base, labels: formatLabelOverride(change.labels) }
    case 'add-tag':
    case 'remove-tag':
      return { ...base, tag: change.tag }
    case 'move-from':
      return {
        ...base,
        annotation: formatPrintingAnnotation(change),
        list: listRefMessage(change.to),
      }
    case 'move-to':
      return {
        ...base,
        annotation: formatPrintingAnnotation(change),
        list: listRefMessage(change.from),
      }
    case 'add-section':
    case 'remove-section':
      return { ...base, section: sectionNameParam(change.section) }
    case 'rename-section':
      return {
        ...base,
        section: sectionNameParam(change.section),
        newSection: sectionNameParam(change.newSection),
      }
    case 'set-section':
      return { ...base, section: sectionNameParam(change.section) }
    case 'set-categories':
      return { ...base, categories: formatCardCategories(change.categories) }
    case 'rename-category':
      return { ...base, category: change.category, newCategory: change.newCategory }
    case 'set-category-order':
      return { ...base, order: formatCardCategories(change.order) }
    case 'set-commander':
    case 'unset-commander':
      return base
    default:
      return unhandledChangeAction(change)
  }
}

/** {@link LocaleParts} rendered in `locale`, as the display fields they fill. */
type RenderedLocaleParts = { [K in keyof LocaleParts]: string }

function renderLocaleParts(parts: LocaleParts, locale: LocaleTag): RenderedLocaleParts {
  const rendered: RenderedLocaleParts = {}
  for (const key of LOCALE_PART_KEYS) {
    const part = parts[key]
    if (part !== undefined) rendered[key] = renderSyncParam(part, locale)
  }
  return rendered
}

/**
 * Normalize a live {@link ChangeEvent}. Defaults to the present tense: these
 * are pending changes a user is deciding whether to save.
 */
export function displayChangeFromEvent(
  change: ChangeEvent,
  tense: ChangeTense = 'present',
): DisplayChange {
  const { plain, deferred } = splitLocaleParts(changeParts(change, tense))
  return { ...plain, ...renderLocaleParts(deferred, currentLocale()) }
}

/**
 * Normalize a change read back out of a `.changes.md` file. Always past
 * tense — the file records what happened — and never carries an `&N` suffix:
 * the block persists the ID into `cardId`, but it is deliberately not rendered,
 * since the UI has no use for an internal line number.
 */
export function displayHistoryChange(change: ChangeEvent): DisplayChange {
  return { ...displayChangeFromEvent(change, 'past'), idSuffix: '' }
}

/**
 * A pending change described as an unrendered message, for text that nests it
 * and is rendered later, in a locale of its own (an API refusal's English, the
 * reader's language in the admin). Its {@link LocaleParts} ride as nested
 * params, so the whole description follows the locale it is rendered in.
 */
export function changeRef(change: ChangeEvent): SyncMessageRef {
  const { plain, deferred } = splitLocaleParts(changeParts(change, 'present'))
  // A locale part steers which key `changeMessage` picks only by being present
  // (a board selects `addToBoard` over `add`), so each present part stands in
  // as a non-empty placeholder while the key is chosen; its params are then
  // replaced by the unrendered parts below.
  const present: Partial<Record<keyof LocaleParts, string>> = {}
  for (const key of LOCALE_PART_KEYS) if (deferred[key] !== undefined) present[key] = key
  const message = changeMessage({ ...plain, ...present })
  const params: SyncMessageParams = { ...message.params }
  for (const key of LOCALE_PART_KEYS) {
    const part = deferred[key]
    if (part !== undefined) params[key] = part
  }
  return { messageKey: message.key, messageParams: params }
}

/**
 * Describe a pending change for a human — "Add Sol Ring (NEO:234) &5".
 *
 * Lives here rather than beside `formatChangeCore` because it is *display*:
 * it follows the UI locale, so it must not sit in the module the persistence
 * fence keeps away from `src/i18n`.
 */
export function formatChange(change: ChangeEvent): string {
  return renderChange(displayChangeFromEvent(change))
}
