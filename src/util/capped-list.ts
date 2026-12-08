import { t } from '../i18n/t'

/** The most candidates a refusal or suggestion list shows before "… and N more". */
export const MAX_LISTED_CANDIDATES = 10

/**
 * The lines of a candidate list a message shows: the first
 * {@link MAX_LISTED_CANDIDATES} items, each rendered by `line`, then one
 * `cli.cardOps.andMore` line counting the rest when there are more. Only the
 * shown items are rendered, so a long list costs nothing past the cap.
 */
export function cappedCandidateLines<T>(items: readonly T[], line: (item: T) => string): string[] {
  const lines = items.slice(0, MAX_LISTED_CANDIDATES).map(line)
  if (items.length > MAX_LISTED_CANDIDATES) {
    lines.push(t('cli.cardOps.andMore', { count: items.length - MAX_LISTED_CANDIDATES }))
  }
  return lines
}
