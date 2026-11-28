import type { ListRef } from '../changes/change-event'
import { listRefDisplay } from '../changes/change-message'
import { t } from '../i18n/t'
import { sectionDisplayNames } from '../list/deck-format'
import { promptKey, type PromptHost } from '../ui/prompt-host'

/**
 * One selectable destination in the move-target picker.
 *
 * `title` and `label` are rendered text rather than message keys because a
 * prompt is built from live data — list names, section names — that has no key
 * to hold. They are resolved with the non-reactive module-level `t` at the
 * moment the picker opens, which is sound here: the picker is short-lived and
 * modal, so there is no window in which a locale switch could leave it stale.
 */
export interface MoveTargetOption {
  /** Display label for the option button. */
  label: string
  /** Apply this destination. The picker closes itself before invoking. */
  onSelect: () => void
  /**
   * Visual hint. `create` renders the "New section…" affordance distinctly from
   * concrete destinations.
   */
  variant?: 'create'
}

/** A pending move-target choice: a titled list of destinations awaiting a pick. */
export interface MoveTargetPrompt {
  title: string
  options: MoveTargetOption[]
}

/** The move-target picker's key. Both apps render it at their root. */
export const MOVE_PROMPT = promptKey<MoveTargetPrompt>('move-target')

/**
 * Open the shared move-target picker: the menus show a single "Move to…" item
 * that opens it. Replaces any prompt already open.
 */
export function promptMoveTarget(prompts: PromptHost, prompt: MoveTargetPrompt): void {
  prompts.open(MOVE_PROMPT, prompt)
}

/**
 * Open the picker to move card(s) into another list. Destinations are labelled
 * with {@link listRefDisplay}; picking one invokes `onPick` with the exact target
 * object that was passed in (generic, so slug-bearing refs survive the round trip).
 */
export function promptListMove<T extends ListRef>(
  prompts: PromptHost,
  targets: readonly T[],
  onPick: (dest: T) => void,
): void {
  promptMoveTarget(prompts, {
    title: t('site.move.toListTitle'),
    options: targets.map((dest) => ({
      label: listRefDisplay(dest),
      onSelect: () => onPick(dest),
    })),
  })
}

/**
 * Open the picker to move card(s) into another section of the current list. Lists
 * the given section names plus a trailing "New section…" entry that invokes `onNew`.
 */
export function promptSectionMove(
  prompts: PromptHost,
  sections: readonly string[],
  onPick: (section: string) => void,
  onNew: () => void,
): void {
  const labels = sectionDisplayNames(sections)
  promptMoveTarget(prompts, {
    title: t('site.move.toSectionTitle'),
    options: [
      ...sections.map((section, index) => ({
        label: labels[index] ?? section,
        onSelect: () => onPick(section),
      })),
      { label: t('site.move.newSection'), variant: 'create', onSelect: onNew },
    ],
  })
}
